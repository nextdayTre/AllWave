// Verification suite for src/engine/consensus.js (Category Waveshaping & Null Testing)
// Run: node test_consensus.mjs

import assert from "node:assert/strict";
import {
  SURVEY_PRESETS,
  buildCategoryPack,
  shapeCategoryWave,
  shiftVoteAmplitude,
  readWaveTally,
  evaluateRoomCapacity,
  verifyHostOrigin,
  createEntityContinuity,
  mintNextPollWave,
  verifyContinuityHandoff,
  nullTestWave,
  subtractMyWave,
  encodeWav16,
} from "./src/engine/consensus.js";

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

console.log("Acoustic Consensus (Category Waveshaping) verification:");

const snackPack = buildCategoryPack(SURVEY_PRESETS.snack);

check("1. four option sine waves occupy disjoint regions with zero cross-talk", () => {
  for (let i = 0; i < snackPack.options.length; i++) {
    for (let j = i + 1; j < snackPack.options.length; j++) {
      const a = snackPack.options[i].audio;
      const b = snackPack.options[j].audio;
      let dot = 0;
      for (let k = 0; k < a.length; k++) dot += a[k] * b[k];
      assert.equal(dot, 0, `expected exact zero overlap between region ${i} and ${j}`);
    }
  }
});

check("2. natural category waveshaping IS the exact tally (Favorite Snack)", () => {
  const votes = [
    ...Array(7).fill("grapes"),
    ...Array(3).fill("cashews"),
    ...Array(2).fill("jelly"),
    ...Array(11).fill("cookies"),
  ];
  const shaped = shapeCategoryWave(snackPack, votes);
  const tally = readWaveTally(snackPack, shaped);
  assert.deepEqual(tally.counts, { grapes: 7, cashews: 3, jelly: 2, cookies: 11 });
  assert.equal(tally.total, 23);
  assert.deepEqual(tally.winners, ["cookies"]);
});

check("3. swapping a vote shifts amplitude directly from one region to another", () => {
  const initial = shapeCategoryWave(snackPack, ["grapes", "cookies", "cookies", "cashews"]);
  const swapped = shiftVoteAmplitude(snackPack, initial, "cookies", "grapes");
  const tally = readWaveTally(snackPack, swapped);
  assert.deepEqual(tally.counts, { grapes: 2, cashews: 1, jelly: 0, cookies: 1 });
  assert.equal(tally.total, 4);
});

check("4. personal validation subtraction lifts exactly 1 unit of amplitude from its region", () => {
  const room = shapeCategoryWave(snackPack, ["grapes", "grapes", "cookies", "cookies", "cookies"]);
  const diff = subtractMyWave(snackPack, room, "cookies");
  assert.equal(diff.presentInRegion, true);
  assert.equal(diff.countBefore, 3);
  assert.equal(diff.countAfter, 2);
});

check("5. trivia mode: correct answer stays exact via Ø null even when wrong option is most popular", () => {
  const triviaPack = buildCategoryPack(SURVEY_PRESETS.trivia);
  // Crowd overwhelmingly votes wrong ("tempo": 10), only 3 pick right ("phase")
  const votes = [
    ...Array(10).fill("tempo"),
    ...Array(3).fill("phase"),
    ...Array(2).fill("reverb"),
  ];
  const room = shapeCategoryWave(triviaPack, votes);
  const tally = readWaveTally(triviaPack, room);
  assert.deepEqual(tally.winners, ["tempo"]); // popular != correct

  // Personal Ø check for a voter who picked "phase" -> exact flat 0 line!
  const rightCheck = nullTestWave(triviaPack, room, { myOptionId: "phase" });
  assert.equal(rightCheck.personalCorrect, true);
  assert.equal(rightCheck.nCorrect, 3);

  // Personal Ø check for a voter who picked "tempo" -> non-zero residual!
  const wrongCheck = nullTestWave(triviaPack, room, { myOptionId: "tempo" });
  assert.equal(wrongCheck.personalCorrect, false);

  // Room Ø residual flattens only the correct region ("phase" -> 0), keeping popular wrong waves visible
  const remTally = readWaveTally(triviaPack, { audio: rightCheck.roomResidualAudio, vis: rightCheck.roomResidualVis });
  assert.deepEqual(remTally.counts, { tempo: 10, phase: 0, reverb: 2, bit: 0 });
});

check("6. room capacity invariant (total_polled_users * max_amp_choice) tracks waiting, complete, and overflow", () => {
  const roomSize = 10;
  const partial = shapeCategoryWave(snackPack, ["grapes", "grapes", "cookies", "cashews", "jelly", "cookies"]);
  const capPartial = evaluateRoomCapacity(snackPack, partial, roomSize);
  assert.equal(capPartial.status, "WAITING");
  assert.equal(capPartial.remainingUsers, 4);
  assert.ok(Math.abs(capPartial.participationRatio - 0.6) < 1e-9);
  assert.ok(Math.abs(capPartial.maxAmplitude - roomSize * snackPack.cfg.voteAmp) < 1e-9);

  const full = shapeCategoryWave(snackPack, [...Array(6).fill("cookies"), ...Array(4).fill("grapes")]);
  const capFull = evaluateRoomCapacity(snackPack, full, roomSize);
  assert.equal(capFull.status, "COMPLETE");
  assert.equal(capFull.remainingUsers, 0);
  assert.ok(Math.abs(capFull.usedAmplitude - capFull.maxAmplitude) < 1e-9);

  const over = shapeCategoryWave(snackPack, Array(11).fill("cookies"));
  const capOver = evaluateRoomCapacity(snackPack, over, roomSize);
  assert.equal(capOver.status, "OVERFLOW");
  assert.equal(capOver.remainingUsers, -1);
});

check("7. portable 16-bit PCM WAV artifact encodes cleanly for personal archival", () => {
  const wav = encodeWav16(snackPack.byId.cookies.audio);
  assert.equal(String.fromCharCode(wav[0], wav[1], wav[2], wav[3]), "RIFF");
  assert.equal(String.fromCharCode(wav[8], wav[9], wav[10], wav[11]), "WAVE");
  assert.ok(wav.byteLength > 44);
});

check("8. polling-entity FM provenance verifies authentic starting category wave & rejects spoofed host", () => {
  const polyPack = buildCategoryPack(SURVEY_PRESETS.trivia, undefined, {
    hostId: "Polymarket · Market Desk",
    questionId: "pm-q412",
  });
  const spoofPack = buildCategoryPack(SURVEY_PRESETS.trivia, undefined, {
    hostId: "Spoofed Impostor",
    questionId: "pm-q412",
  });
  const room = shapeCategoryWave(polyPack, ["tempo", "tempo", "phase", "phase", "phase", "bit"]);
  // Host FM does not interfere with exact option tallying
  const tally = readWaveTally(polyPack, room);
  assert.deepEqual(tally.counts, { tempo: 2, phase: 3, reverb: 0, bit: 1 });

  // Authentic starting category wave null-verifies to exact 0 residual
  const okCheck = verifyHostOrigin(polyPack, room, polyPack.parent);
  assert.equal(okCheck.authentic, true);
  assert.ok(okCheck.maxErr < 1e-6, `expected exact zero residual, got ${okCheck.maxErr}`);

  // Different host FM signature fails origin verification cleanly
  const badCheck = verifyHostOrigin(polyPack, room, spoofPack.parent);
  assert.equal(badCheck.authentic, false);
  assert.ok(badCheck.maxErr > 0.01);
});

check("9. self-generative entity FM time-continuity builds a Trust Vector & catches impersonators", () => {
  const t0 = 1764720000000;
  const chain = createEntityContinuity("Polymarket · Market Desk");
  const p1 = mintNextPollWave(chain, { questionId: "pm-q410", timestampMs: t0 });
  const p2 = mintNextPollWave(chain, { questionId: "pm-q411", timestampMs: t0 + 3600_000 });
  const p3 = mintNextPollWave(chain, { questionId: "pm-q412", timestampMs: t0 + 7200_000 });

  // Consecutive authentic polls land with exact zero phase discontinuity
  const h12 = verifyContinuityHandoff(p1, p2);
  const h23 = verifyContinuityHandoff(p2, p3);
  assert.equal(h12.continuous, true);
  assert.equal(h23.continuous, true);
  assert.ok(h12.phaseJumpRad < 1e-9);
  assert.ok(h23.phaseJumpRad < 1e-9);

  // Trust Vector accumulates all 3 published starting waves
  assert.equal(chain.history.length, 3);
  assert.equal(chain.trustHex.length, 32);

  // Impostor using the EXACT same hostId string outside the continuous chain breaks phase continuity!
  const impostorChain = createEntityContinuity("Polymarket · Market Desk");
  const fakeP3 = mintNextPollWave(impostorChain, { questionId: "pm-q412", timestampMs: t0 + 7200_000 });
  const badHandoff = verifyContinuityHandoff(p2, fakeP3);
  assert.equal(badHandoff.continuous, false);
  assert.ok(badHandoff.phaseJumpRad > 1e-3);
});

console.log(`\nPASS: ${passed}/${passed} checks passed.`);
