/**
 * Creature Integration Tests
 *
 * These tests validate creature behaviors by:
 * 1. Loading test puzzles with creatures
 * 2. Playing recorded songs to create harmony/dissonance
 * 3. Verifying creature movement based on consonance/dissonance
 * 4. Testing audible range and singing timing
 *
 * Note: Tests are async because tick() uses jest.runAllTimersAsync()
 * to properly handle async instrument playback.
 */

/**
 * Creature movement tests using real timers
 *
 * WHY REAL TIMERS: Movement requires detecting simultaneous playback - both
 * the creature AND player must have active notes at the same moment. With fake
 * timers, jest.runAllTimersAsync() resolves all pending setTimeout callbacks
 * at once, causing notes to start and end before the entity update loop runs.
 * It's difficult to orchestrate both instruments into an "actively playing"
 * state during the same update cycle.
 *
 * With real timers, small delays in realTimeUpdate() let instrument callbacks
 * fire naturally between entity updates, creating genuine note overlap.
 *
 * These tests use high BPM (480) for faster execution - a whole note is 500ms.
 */
describe('Creature movement from consonance/dissonance', () => {
  // Helper to run game loop updates with real timers
  const realTimeUpdate = async (testCtx, durationMs, stepMs = 16) => {
    const steps = Math.ceil(durationMs / stepMs);
    const entityManager = testCtx.getEntityManager();

    for (let i = 0; i < steps; i += 1) {
      const dt = stepMs / 1000;

      // Update musical clock
      const clock = testCtx.getMusicalClock();
      if (clock) {
        clock.update(dt);
      }

      // Update all entities
      entityManager.update(dt);

      // Small real delay to let instrument timers fire
      // eslint-disable-next-line no-promise-executor-return
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
  };

  // Helper to start the test singer (works with real timers)
  // Uses high BPM (480) and whole note for faster test execution
  const startSinging = async (testCtx, pitch) => {
    testCtx.startSinging([{ pitch, length: '1/1' }], 480);
    // Wait for instrument to start
    // eslint-disable-next-line no-promise-executor-return
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  beforeEach(() => {
    // Switch to real timers for movement tests
    jest.useRealTimers();
    // Reset playback state using test context API
    ctx.stopSinging();
  });

  afterEach(() => {
    // Stop any playback and reset state using test context API
    ctx.stopSinging();
    // Restore fake timers for other tests
    jest.useFakeTimers();
  });

  describe('attraction from consonant intervals', () => {
    it('moves toward player when a singer at the player sings consonant interval (major 3rd)', async () => {
      ctx.loadPuzzle('creature-consonance');

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      // Start playback immediately and run long enough to cover multiple singing cycles
      await startSinging(ctx, 'E4');
      await realTimeUpdate(ctx, 800);

      expect(creature.position.x).toBeLessThan(originalX);
    }, 10000);

    it('a lured creature parks at contact distance — it never enters the player', async () => {
      // Overlapping bodies wedge the player unrecoverably (every escape move
      // still collides), so creatures collide with the player symmetrically.
      ctx.loadPuzzle('creature-consonance');

      const creature = ctx.getCreatures()[0];
      // Start the creature just two units from the player (player at 15,15)
      creature.position.x = 17;
      creature.position.z = 15;

      await startSinging(ctx, 'E4');
      await realTimeUpdate(ctx, 800);

      const player = ctx.getPlayerPosition();
      const dist = Math.hypot(creature.position.x - player.x, creature.position.z - player.z);
      // Creature radius 0.9 + player collision radius 0.4 = 1.3 contact
      expect(dist).toBeGreaterThanOrEqual(1.25);
    }, 10000);

    it('moves toward player when a singer at the player sings consonant interval (minor 3rd)', async () => {
      ctx.loadPuzzle('creature-consonance');

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      await startSinging(ctx, 'Eb4');
      await realTimeUpdate(ctx, 800);

      expect(creature.position.x).toBeLessThan(originalX);
    }, 10000);

    it('moves toward player when a singer at the player sings consonant interval (major 6th)', async () => {
      ctx.loadPuzzle('creature-consonance');

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      await startSinging(ctx, 'A4');
      await realTimeUpdate(ctx, 800);

      expect(creature.position.x).toBeLessThan(originalX);
    }, 10000);
  });

  describe('repulsion from dissonant intervals', () => {
    it('moves away from player when a singer at the player sings dissonant interval (minor 2nd)', async () => {
      ctx.loadPuzzle('creature-dissonance');

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      await startSinging(ctx, 'C#4');
      await realTimeUpdate(ctx, 800);

      expect(creature.position.x).toBeGreaterThan(originalX);
    }, 10000);

    it('moves away from player when a singer at the player sings dissonant interval (tritone)', async () => {
      ctx.loadPuzzle('creature-dissonance');

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      await startSinging(ctx, 'F#4');
      await realTimeUpdate(ctx, 800);

      expect(creature.position.x).toBeGreaterThan(originalX);
    }, 10000);

    it('moves away from player when a singer at the player sings dissonant interval (major 7th)', async () => {
      ctx.loadPuzzle('creature-dissonance');

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      await startSinging(ctx, 'B4');
      await realTimeUpdate(ctx, 800);

      expect(creature.position.x).toBeGreaterThan(originalX);
    }, 10000);
  });

  describe('no movement from perfect intervals', () => {
    it('does not move when a singer at the player sings unison (same pitch)', async () => {
      ctx.loadPuzzle('creature-perfect-interval');

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      await startSinging(ctx, 'C4');
      await realTimeUpdate(ctx, 800);

      expect(creature.position.x).toBeCloseTo(originalX, 1);
    }, 10000);

    it('does not move when a singer at the player sings octave', async () => {
      ctx.loadPuzzle('creature-perfect-interval');

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      await startSinging(ctx, 'C5');
      await realTimeUpdate(ctx, 800);

      expect(creature.position.x).toBeCloseTo(originalX, 1);
    }, 10000);

    it('does not move when a singer at the player sings perfect 5th', async () => {
      ctx.loadPuzzle('creature-perfect-interval');

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      await startSinging(ctx, 'G4');
      await realTimeUpdate(ctx, 800);

      expect(creature.position.x).toBeCloseTo(originalX, 1);
    }, 10000);

    it('does not move when a singer at the player sings perfect 4th', async () => {
      ctx.loadPuzzle('creature-perfect-interval');

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      await startSinging(ctx, 'F4');
      await realTimeUpdate(ctx, 800);

      expect(creature.position.x).toBeCloseTo(originalX, 1);
    }, 10000);
  });

  describe('only reacting while singing', () => {
    it('does not move when creature is not singing', async () => {
      // Use singing-timing fixture: interval=8, so creature sings at beat 0, then not until beat 8
      // At 480 BPM, a quarter note is 125ms, 8 beats is 1000ms
      ctx.loadPuzzle('creature-singing-timing');

      // Advance past the first song (D4 quarter note = 125ms at 480 BPM)
      await realTimeUpdate(ctx, 200);

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      // Now creature is resting (not singing until beat 8)
      await startSinging(ctx, 'C#4');
      await realTimeUpdate(ctx, 400);

      // Should not move since creature isn't singing
      expect(creature.position.x).toBeCloseTo(originalX, 1);
    }, 10000);

    it('moves when creature is actively singing', async () => {
      ctx.loadPuzzle('creature-dissonance');

      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      const originalX = creature.position.x;

      // C#4 against C4 = minor 2nd = dissonant = repulsion
      await startSinging(ctx, 'C#4');
      await realTimeUpdate(ctx, 800);

      expect(creature.position.x).toBeGreaterThan(originalX);
    }, 10000);

    it('feels only the forces of the current pass: none once the harmony stops', async () => {
      ctx.loadPuzzle('creature-consonance');
      const creature = ctx.getCreatures()[0];
      const originalX = creature.position.x;
      await startSinging(ctx, 'E4');
      await realTimeUpdate(ctx, 800);
      expect(creature.position.x).toBeLessThan(originalX); // it was pulled

      ctx.stopSinging();
      creature.calculateForces();

      expect(creature.forces).toEqual([]);
    }, 10000);
  });
});

/**
 * Wall-sliding collision response (core/SlideResolver): a creature pushed into
 * a wall at an angle must slide ALONG the wall, not stop dead. A creature
 * pushed straight into a wall must still stop.
 */
describe('Creature wall sliding', () => {
  // Drive the loop while KEEPING the player continuously "singing": one whole
  // note lasts ~500ms at 480 BPM, so re-trigger playback every ~400ms so the
  // creature feels a sustained force (long enough to reach a wall and slide).
  const pullContinuously = async (testCtx, pitch, durationMs, stepMs = 16) => {
    const steps = Math.ceil(durationMs / stepMs);
    const entityManager = testCtx.getEntityManager();
    const retriggerEvery = Math.round(400 / stepMs);
    for (let i = 0; i < steps; i += 1) {
      if (i % retriggerEvery === 0) {
        testCtx.startSinging([{ pitch, length: '1/1' }], 480);
      }
      const dt = stepMs / 1000;
      const clock = testCtx.getMusicalClock();
      if (clock) clock.update(dt);
      entityManager.update(dt);
      // eslint-disable-next-line no-promise-executor-return
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
  };

  beforeEach(() => {
    jest.useRealTimers();
    ctx.stopSinging();
  });

  afterEach(() => {
    ctx.stopSinging();
    jest.useFakeTimers();
  });

  // Wall row spans grid z=6 (world z=18, south face z=19.5). Creature (C4) starts
  // just south of it at world (30, 21); pressed on that face it sits at z~20.4.
  it('slides along a wall when pushed into it diagonally', async () => {
    ctx.loadPuzzle('creature-wall-slide');
    const creature = ctx.getCreatures()[0];
    const startX = creature.position.x; // 30
    // Player NORTHEAST of the creature and BEYOND the wall: attraction (major 3rd)
    // pulls it north (into the wall) AND east (along it).
    ctx.setPlayerPosition({ x: 15 * 3, y: 0, z: 3 * 3 }); // world (45, 9)

    await pullContinuously(ctx, 'E4', 6000); // E4 is consonant with C4 => attraction

    // Slid EAST along the wall: the wall-parallel (x) axis advanced well past
    // start even though the wall-normal (north/z) axis was blocked the whole time.
    expect(creature.position.x).toBeGreaterThan(startX + 3);
    // ...while the blocked axis never penetrated the wall (south face z=19.5),
    // yet did reach it (a non-sliding creature would be stuck near its start z).
    expect(creature.position.z).toBeGreaterThan(19.5);
    expect(creature.position.z).toBeLessThan(23);
  }, 15000);

  it('stops dead when pushed straight into a wall (no false slide)', async () => {
    ctx.loadPuzzle('creature-wall-slide');
    const creature = ctx.getCreatures()[0];
    const startX = creature.position.x; // 30
    // Player DIRECTLY north of the creature: attraction is purely north, into the
    // wall, with no wall-parallel component to slide on.
    ctx.setPlayerPosition({ x: 10 * 3, y: 0, z: 3 * 3 }); // world (30, 9), same x as creature

    await pullContinuously(ctx, 'E4', 6000);

    // No lateral drift, and it did not cross the wall
    expect(Math.abs(creature.position.x - startX)).toBeLessThan(0.5);
    expect(creature.position.z).toBeGreaterThan(19.5);
    expect(creature.position.z).toBeLessThan(23);
  }, 15000);
});

/**
 * Creature-to-creature harmony tests using real timers
 */
describe('Creature-to-creature harmony', () => {
  // Helper to run game loop updates with real timers
  const realTimeUpdate = async (testCtx, durationMs, stepMs = 16) => {
    const steps = Math.ceil(durationMs / stepMs);
    const entityManager = testCtx.getEntityManager();

    for (let i = 0; i < steps; i += 1) {
      const dt = stepMs / 1000;

      const clock = testCtx.getMusicalClock();
      if (clock) {
        clock.update(dt);
      }

      entityManager.update(dt);
      // eslint-disable-next-line no-promise-executor-return
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
  };

  beforeEach(() => {
    jest.useRealTimers();
    // Reset playback state using test context API
    ctx.stopSinging();
  });

  afterEach(() => {
    // Stop any playback and reset state using test context API
    ctx.stopSinging();
    jest.useFakeTimers();
  });

  it('creatures move toward each other when singing consonant intervals', async () => {
    ctx.loadPuzzle('creature-two-creatures-harmony');

    // Puzzle has two creatures: grid x=5 -> world x=15, grid x=15 -> world x=45
    // WORLD_SCALE = 3, so grid positions are multiplied by 3
    const creatures = ctx.getCreatures();
    const leftCreature = creatures.find((c) => c.position.x < 30);
    const rightCreature = creatures.find((c) => c.position.x > 30);

    const originalLeftX = leftCreature.position.x;
    const originalRightX = rightCreature.position.x;

    // Both creatures sing at beat 0 with whole notes (1000ms at 480 BPM)
    // C4 + E4 = major 3rd = consonant = attraction toward each other
    await realTimeUpdate(ctx, 400);

    // Left creature should move right (toward other creature)
    // Right creature should move left (toward other creature)
    expect(leftCreature.position.x).toBeGreaterThan(originalLeftX);
    expect(rightCreature.position.x).toBeLessThan(originalRightX);
  }, 10000);
});

describe('Creature singing at correct intervals', () => {
  it('sings at the specified interval', async () => {
    // Load puzzle with interval=8
    ctx.loadPuzzle('creature-singing-timing');

    // Creature sings at beat 0 (nextSingBeat starts at 0)
    // Need to advance enough time for instrument to play and emit note
    await ctx.advanceBeats(1);

    const initialNotes = ctx.getEmittedNotes();
    // Filter for creature notes - exclude player notes (source !== 'player')
    const creatureNotes = initialNotes.filter((n) => n.source !== 'player');

    // Creature should have sung D4 at beat 0
    expect(creatureNotes.length).toBeGreaterThan(0);
    expect(creatureNotes.some((n) => n.pitch === 'D4')).toBe(true);

    // Clear and advance to next sing time (interval=8)
    ctx.clearEmittedNotes();
    await ctx.advanceBeats(8);

    // Assert: creature sang again (D4 note emitted at beat 8)
    const notes = ctx.getEmittedNotes();
    const laterCreatureNotes = notes.filter((n) => n.source !== 'player');
    expect(laterCreatureNotes.length).toBeGreaterThan(0);
    expect(laterCreatureNotes.some((n) => n.pitch === 'D4')).toBe(true);
  });

  it('sings repeatedly at interval boundaries', async () => {
    // Use singing-timing fixture: D4 quarter note, interval=8
    ctx.loadPuzzle('creature-singing-timing');

    // Capture first song at beat 0
    await ctx.advanceBeats(1);
    const firstNotes = ctx.getEmittedNotes();
    const firstD4 = firstNotes.filter((n) => n.source !== 'player' && n.pitch === 'D4');
    expect(firstD4.length).toBe(1);

    ctx.clearEmittedNotes();

    // Advance to beat 8 + 1 to capture second song
    await ctx.advanceBeats(8);
    const secondNotes = ctx.getEmittedNotes();
    const secondD4 = secondNotes.filter((n) => n.source !== 'player' && n.pitch === 'D4');
    expect(secondD4.length).toBeGreaterThanOrEqual(1);
  });
});

describe("Creature audible range and the pole's reach", () => {
  // Creature at grid (5,0,0) -> world (15,0,0), audibleRange=10: the pole
  // reaches it within audibleRange * 0.5 = 5
  it("is out of the pole's reach when the player is outside its audible range", async () => {
    ctx.loadPuzzle('creature-audible-range');
    await ctx.tick(16); // player at distance 15 > range 10

    ctx.pressKey('r');
    await ctx.finishPole();

    expect(ctx.getInventorySlot(0)).toBeNull();
    expect(ctx.getCreatures()).toHaveLength(1);
  });

  it('is absorbed when the player is within its absorb range', async () => {
    ctx.loadPuzzle('creature-audible-range');
    ctx.setPlayerPosition({ x: 11, y: 0, z: 0 }); // distance 4 < 5
    ctx.face(-Math.PI / 2); // facing it (east)
    await ctx.tick(16);

    ctx.pressKey('r');
    await ctx.finishPole();

    expect(ctx.getInventorySlot(0).song[0].pitch).toBe('C4');
    expect(ctx.getCreatures()).toHaveLength(0);
  });

  it('is out of reach outside its absorb range though inside its audible range', async () => {
    ctx.loadPuzzle('creature-audible-range');
    ctx.setPlayerPosition({ x: 8, y: 0, z: 0 }); // distance 7: audible, not reachable
    await ctx.tick(16);

    ctx.pressKey('r');
    await ctx.finishPole();

    expect(ctx.getInventorySlot(0)).toBeNull();
    expect(ctx.getCreatures()).toHaveLength(1);
  });
});

/**
 * Creature elevation behavior tests
 *
 * Phase 5: Creatures track elevation, traverse ramps, are blocked by
 * elevation boundaries, and 3D distance affects audio naturally.
 */
/* eslint-disable import/first -- section header for the suite below; imports
   are hoisted by babel-jest so the placement is cosmetic */
import {
  ELEVATION_HEIGHT,
  WORLD_SCALE,
  CREATURE_HOVER_HEIGHT,
  CREATURE_DECELERATION,
  CREATURE_REST_VELOCITY,
  CREATURE_PHYSICS_PASSES,
  DEFAULT_CREATURE_MAX_SPEED,
  ATTRACTION_FORCE_STRENGTH,
  REPULSION_FORCE_STRENGTH,
} from 'core/constants';
import { getDistance, getDistanceVolume } from 'core/utils';
/* eslint-enable import/first */

describe('Creature elevation behavior', () => {
  describe('elevation tracking', () => {
    it('creature spawned at elevation 1 has correct Y position', () => {
      ctx.loadPuzzle('elevation-basic');
      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      // Creature at grid (7,6), y=1 -> position.y = 1 * ELEVATION_HEIGHT = 3.0
      expect(creature.position.y).toBe(ELEVATION_HEIGHT);
      expect(creature.elevation).toBe(1);
    });

    it('creature visual floats above the floor of its elevation', () => {
      ctx.loadPuzzle('elevation-basic');
      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      // Resting on the E1 floor would put the body's centre at 3.0 + 0.9; the
      // ball-lightning visual hovers CREATURE_HOVER_HEIGHT above that
      expect(creature.mesh.position.y).toBeCloseTo(
        ELEVATION_HEIGHT + creature.size + CREATURE_HOVER_HEIGHT,
        5
      );
    });

    it('the hover is visual only — the physics position stays on the floor', () => {
      ctx.loadPuzzle('elevation-basic');
      const creature = ctx.getCreatures()[0];
      expect(creature.position.y).toBe(ELEVATION_HEIGHT);
      expect(creature.mesh.position.y - creature.size).toBeGreaterThan(creature.position.y);
    });
  });

  describe('movement with elevation', () => {
    // Real-timer helpers (same pattern as existing movement tests)
    const realTimeUpdate = async (testCtx, durationMs, stepMs = 16) => {
      const steps = Math.ceil(durationMs / stepMs);
      const entityManager = testCtx.getEntityManager();

      for (let i = 0; i < steps; i += 1) {
        const dt = stepMs / 1000;
        const clock = testCtx.getMusicalClock();
        if (clock) clock.update(dt);
        entityManager.update(dt);
        // eslint-disable-next-line no-promise-executor-return
        await new Promise((resolve) => setTimeout(resolve, stepMs));
      }
    };

    const startSinging = async (testCtx, pitch) => {
      testCtx.startSinging([{ pitch, length: '1/1' }], 480);
      // eslint-disable-next-line no-promise-executor-return
      await new Promise((resolve) => setTimeout(resolve, 20));
    };

    beforeEach(() => {
      jest.useRealTimers();
      ctx.stopSinging();
    });

    afterEach(() => {
      ctx.stopSinging();
      jest.useFakeTimers();
    });

    it('creature pushed by consonant force traverses a ramp to a higher floor', async () => {
      ctx.loadPuzzle('creature-elevation-ramp');
      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      // Creature starts on the ramp cell (grid 7,9) at elevation 0
      expect(creature.elevation).toBe(0);

      // Play E4 - consonant with C4 (major 3rd) = attraction toward player (north)
      // Player is at grid (7,5) on elevation 1, north of the ramp
      await startSinging(ctx, 'E4');
      await realTimeUpdate(ctx, 6000);

      // Creature should have moved north along the ramp, increasing elevation
      // Force-based movement accumulates slowly; verify creature climbed the ramp
      expect(creature.elevation).toBeGreaterThan(0);
      expect(creature.position.y).toBeGreaterThan(0);
      expect(creature.position.z).toBeLessThan(27); // Moved north from ramp center
    }, 15000);

    it('the floating visual follows the creature as it moves', async () => {
      ctx.loadPuzzle('creature-elevation-ramp');
      const creature = ctx.getCreatures()[0];

      await startSinging(ctx, 'E4');
      await realTimeUpdate(ctx, 400);

      expect(creature.mesh.position.x).toBe(creature.position.x);
      expect(creature.mesh.position.z).toBe(creature.position.z);
      expect(creature.mesh.position.y).toBeCloseTo(
        creature.position.y + creature.size + CREATURE_HOVER_HEIGHT,
        5
      );
    }, 10000);

    it('creature Y position updates as it moves along a ramp', async () => {
      ctx.loadPuzzle('creature-elevation-ramp');
      const creature = ctx.getCreatures()[0];
      // Creature starts at y=0 from puzzle data, but is on the ramp cell (grid 7,9)
      expect(creature.position.y).toBe(0);

      // A single entity update should cause Y to update from getFloorY (ramp interpolation)
      await startSinging(ctx, 'E4');
      await realTimeUpdate(ctx, 50);

      // Y should now reflect the ramp position (between 0 and ELEVATION_HEIGHT)
      expect(creature.position.y).toBeGreaterThan(0);
    }, 10000);

    it('creature is blocked by elevation change without a ramp', async () => {
      ctx.loadPuzzle('creature-elevation-blocked');
      const creatures = ctx.getCreatures();
      const creature = creatures[0];
      // Creature at grid (5,9) -> world (15, 0, 27), elevation 0
      // Elevated floor starts at grid z=8 (elevation 1), no ramp at x=5

      // Play E4 - consonant = attraction toward player (north)
      await startSinging(ctx, 'E4');
      await realTimeUpdate(ctx, 800);

      // Creature should NOT have crossed onto elevation 1
      expect(creature.elevation).toBe(0);
    }, 10000);

    it('creature velocity resets to zero when blocked by elevation boundary', async () => {
      ctx.loadPuzzle('creature-elevation-blocked');
      const creature = ctx.getCreatures()[0];

      // Push creature toward boundary
      await startSinging(ctx, 'E4');
      await realTimeUpdate(ctx, 600);

      // Stop playback so no new forces are applied
      ctx.stopSinging();

      // Run a few more frames - with no forces and velocity zeroed on block, speed decays
      await realTimeUpdate(ctx, 100);

      const speed = Math.sqrt(creature.velocity.x ** 2 + creature.velocity.z ** 2);
      expect(speed).toBeLessThan(0.5);
      expect(creature.elevation).toBe(0);
    }, 10000);
  });

  describe('cross-elevation audio', () => {
    it('creature on elevation 1 is quieter to player on elevation 0 than same-floor creature', () => {
      ctx.loadPuzzle('elevation-basic');
      const creature = ctx.getCreatures()[0]; // elevation 1, position.y = 3.0

      // Move player closer so creature is within audibleRange (15)
      // Creature at world (21, 3.0, 18). Player at elevation 0.
      ctx.setPlayerPosition({ x: 21, y: 1.8, z: 28 });
      const playerPos = ctx.getPlayerPosition();

      // 3D distance includes Y component from elevation difference
      const dist3D = getDistance(creature.position, playerPos);

      // XZ-only distance (what it would be without any Y component)
      const distXZ = Math.sqrt(
        (creature.position.x - playerPos.x) ** 2 + (creature.position.z - playerPos.z) ** 2
      );

      // 3D distance exceeds XZ distance because Y difference adds to it
      expect(dist3D).toBeGreaterThan(distXZ);

      // Volume from 3D distance is lower than from XZ-only distance
      expect(getDistanceVolume(dist3D, creature.audibleRange)).toBeLessThan(
        getDistanceVolume(distXZ, creature.audibleRange)
      );
    });

    it('creature beyond audibleRange (including Y distance) is silent', async () => {
      ctx.loadPuzzle('elevation-ramp'); // Has elevation grid

      // Add creature at elevation 1 with small audibleRange
      const creature = ctx.addCreature({
        position: { x: 7 * WORLD_SCALE, y: ELEVATION_HEIGHT, z: 6 * WORLD_SCALE },
        song: [{ pitch: 'C4', length: '1/4' }],
        interval: 4,
        audibleRange: 4,
      });

      // Position player so XZ distance < 4 but 3D distance > 4
      // Creature at (21, 3.0, 18). Player Y = 1.8 at elevation 0.
      // Y diff = 1.2. Need XZ dist where sqrt(xz^2 + 1.44) > 4, so xz^2 > 14.56, xz > 3.81
      // Set player at (21, 1.8, 14.1) -> XZ dist = 3.9
      // 3D dist = sqrt(3.9^2 + 1.2^2) = sqrt(15.21 + 1.44) = sqrt(16.65) ≈ 4.08 > 4
      ctx.setPlayerPosition({ x: 21, y: 1.8, z: 14.1 });

      await ctx.tick(16);

      // Verify 3D distance exceeds audible range
      const dist = getDistance(creature.position, ctx.getPlayerPosition());
      expect(dist).toBeGreaterThan(creature.audibleRange);

      // Out of the pole's reach too (too far in 3D)
      expect(creature.isAbsorbable).toBe(false);
    });
  });
});

/**
 * What a creature hears (forEachSoundSource: the ONE source model behind
 * both its forces and its colour). sing() sounds a song's first note at
 * once, so these need no timers.
 */
describe('What a creature hears', () => {
  const sing = (creature) => {
    creature.sing();
    return creature;
  };
  const addSinger = (pitch, x) =>
    ctx.addCreature({
      position: { x, y: 0, z: 5 * WORLD_SCALE },
      song: [{ pitch, length: '1/1' }],
    });

  it("hears its area's sounding creatures in the area's order, as they come and go", () => {
    ctx.loadPuzzle('creature-two-creatures-harmony'); // C4 and E4, in range of each other
    const [c4, e4] = ctx.getCreatures();
    expect(c4.heardNotes()).toEqual([]);

    sing(e4);
    expect(c4.heardNotes()).toEqual([64]);

    // One joins mid-game
    const g4 = sing(addSinger('G4', 10 * WORLD_SCALE));
    expect(c4.heardNotes()).toEqual([64, 67]);

    // One leaves: gone from the very next listen
    ctx.getEntityManager().remove(e4.id);
    expect(c4.heardNotes()).toEqual([67]);

    // One leaves and another arrives between two listens: the same head
    // count, a different crowd
    ctx.getEntityManager().remove(g4.id);
    sing(addSinger('A4', 12 * WORLD_SCALE));
    expect(c4.heardNotes()).toEqual([69]);
  });

  it("feels each heard source's own push or pull, afresh every pass", () => {
    ctx.loadPuzzle('creature-two-creatures-harmony');
    const [c4, e4] = ctx.getCreatures(); // E4 due east of C4: a major 3rd pulls
    // A D4 due south of C4: a major 2nd pushes
    const d4 = ctx.addCreature({
      position: { x: c4.position.x, y: 0, z: c4.position.z + 15 },
      song: [{ pitch: 'D4', length: '1/1' }],
    });
    [c4, e4, d4].forEach(sing);

    c4.calculateForces();
    expect(c4.forces).toEqual([
      { x: ATTRACTION_FORCE_STRENGTH, z: 0 },
      { x: 0, z: -REPULSION_FORCE_STRENGTH },
    ]);

    // The D4 moves round to the west: now it pushes east
    d4.position.x = c4.position.x - 15;
    d4.position.z = c4.position.z;
    c4.calculateForces();
    expect(c4.forces).toEqual([
      { x: ATTRACTION_FORCE_STRENGTH, z: 0 },
      { x: REPULSION_FORCE_STRENGTH, z: 0 },
    ]);
  });
});

/**
 * A creature AT REST (no force, no velocity) skips its movement pass as a
 * no-op (Creature.updateMovement). The skip must be EXACT: a resting
 * creature ends every frame bit for bit where a full pass would, anything
 * that moves or re-layers it is re-floored by the next frame, and its first
 * force wakes it into exactly the move a full pass makes. A creature that
 * coasts rests again once its velocity is spent (CREATURE_REST_VELOCITY).
 */
/* eslint-disable import/first -- section header for the suite below; imports
   are hoisted by babel-jest so the placement is cosmetic */
import { getFloorY } from 'core/ElevationMovement';
/* eslint-enable import/first */

describe('Creature at rest', () => {
  // Everything a movement pass writes. toEqual compares numbers with
  // Object.is, so a -0 never passes for a +0.
  const passState = (creature) => ({
    position: { ...creature.position },
    elevation: creature.elevation,
    velocity: { ...creature.velocity },
    mesh: { x: creature.mesh.position.x, y: creature.mesh.position.y, z: creature.mesh.position.z },
    soundsFromPosition: creature.instrument.sourcePosition === creature.position,
  });

  it('ends every frame bit for bit where it was: on the ground, a platform and a ramp', async () => {
    ctx.loadPuzzle('elevation-basic'); // its C4 creature is up on the E1 platform
    // All C4 (unisons pull nothing), so all three stay at rest
    ctx.addCreature({ position: { x: 2 * WORLD_SCALE, y: 0, z: 12 * WORLD_SCALE } });
    // Partway up the north ramp at grid (7,9): a fractional layer
    const onRamp = ctx.addCreature({
      position: { x: 7 * WORLD_SCALE, y: 0, z: 9 * WORLD_SCALE + 0.5 },
    });
    const creatures = ctx.getCreatures();
    await ctx.tick(48); // the first passes floor them
    expect(onRamp.elevation).toBeGreaterThan(0);
    expect(onRamp.elevation).toBeLessThan(1);

    const settled = creatures.map(passState);
    for (let frame = 0; frame < 30; frame += 1) {
      // eslint-disable-next-line no-await-in-loop
      await ctx.tick(16);
      expect(creatures.map(passState)).toEqual(settled);
    }
    creatures.forEach((creature) => expect(creature.velocity).toEqual({ x: 0, z: 0 }));
  });

  it('is re-floored by the next frame when anything moves or re-layers it', async () => {
    ctx.loadPuzzle('elevation-basic');
    const [creature] = ctx.getCreatures(); // on the E1 platform at grid (7,6)
    await ctx.tick(48);

    // Lifted off its floor: back down onto the platform
    creature.position.y += 1;
    await ctx.tick(16);
    expect(creature.position.y).toBe(ELEVATION_HEIGHT);

    // Moved to the layer UNDER its platform (the cell is walkable at 0 and 1)
    creature.elevation = 0;
    await ctx.tick(16);
    expect(creature.position.y).toBe(0);
    expect(creature.elevation).toBe(0);

    // Carried onto the ramp: it takes the slope's height there
    creature.position.x = 7 * WORLD_SCALE;
    creature.position.z = 9 * WORLD_SCALE + 0.5;
    await ctx.tick(16);
    const rampY = getFloorY(creature.position.x, creature.position.z, creature.area.elevationGrid);
    expect(rampY).toBeGreaterThan(0);
    expect(creature.position.y).toBe(rampY);
    expect(creature.elevation).toBe(rampY / ELEVATION_HEIGHT);
  });

  it('wakes on its first force into exactly the move a full pass makes', async () => {
    ctx.loadPuzzle('elevation-basic');
    const creature = ctx.addCreature({
      position: { x: 2 * WORLD_SCALE, y: 0, z: 12 * WORLD_SCALE },
    });
    await ctx.tick(160); // long at rest
    const { x, z } = creature.position;

    const dt = 1 / 60;
    creature.forces.push({ x: 3, z: -4 });
    creature.updateMovement(dt);

    // From rest: velocity = force * dt, decelerated once; then one step of it
    const vx = 3 * dt * CREATURE_DECELERATION;
    const vz = -4 * dt * CREATURE_DECELERATION;
    expect(creature.velocity).toEqual({ x: vx, z: vz });
    expect(creature.position.x).toBe(x + vx * dt);
    expect(creature.position.z).toBe(z + vz * dt);
  });

  it('rests again once a coast is spent: velocity exactly 0, then nothing moves', async () => {
    ctx.loadPuzzle('elevation-basic');
    const creature = ctx.addCreature({
      position: { x: 2 * WORLD_SCALE, y: 0, z: 12 * WORLD_SCALE },
    });
    await ctx.tick(48);
    creature.velocity.x = DEFAULT_CREATURE_MAX_SPEED; // flung at full speed
    creature.velocity.z = -5;

    // Decaying from full speed, a pass's velocity is spent after this many
    // passes; one frame more and the creature must be resting
    const passes = Math.ceil(
      Math.log(CREATURE_REST_VELOCITY / DEFAULT_CREATURE_MAX_SPEED) /
        Math.log(CREATURE_DECELERATION)
    );
    await ctx.tick((Math.ceil(passes / CREATURE_PHYSICS_PASSES) + 1) * 16);
    expect(creature.velocity).toEqual({ x: 0, z: 0 });

    const settled = passState(creature);
    for (let frame = 0; frame < 30; frame += 1) {
      // eslint-disable-next-line no-await-in-loop
      await ctx.tick(16);
      expect(passState(creature)).toEqual(settled);
    }
  });

  it('coasts exactly as plain decay until a velocity is spent, then zeroes it', async () => {
    ctx.loadPuzzle('elevation-basic');
    const creature = ctx.addCreature({
      position: { x: 2 * WORLD_SCALE, y: 0, z: 12 * WORLD_SCALE },
    });
    await ctx.tick(48);
    let { x, z } = creature.position;
    // x coasts down from a stroll; z is nearly spent already
    let vx = 2;
    let vz = -3 * CREATURE_REST_VELOCITY;
    creature.velocity.x = vx;
    creature.velocity.z = vz;

    const dt = 1 / 60;
    const spent = (v) => (Math.abs(v) < CREATURE_REST_VELOCITY ? 0 : v);
    for (let pass = 0; pass < 200; pass += 1) {
      creature.updateMovement(dt);
      // No force: decelerate, take the step, and only then is a spent
      // velocity zeroed — any velocity still above the threshold, bit for bit
      vx *= CREATURE_DECELERATION;
      vz *= CREATURE_DECELERATION;
      x += vx * dt;
      z += vz * dt;
      vx = spent(vx);
      vz = spent(vz);
      expect(creature.velocity).toEqual({ x: vx, z: vz });
      expect(creature.position.x).toBe(x);
      expect(creature.position.z).toBe(z);
    }
    expect(creature.velocity).toEqual({ x: 0, z: 0 });
  });

  it('treats signed zeros exactly as a full pass does', async () => {
    // Nothing in the game makes a -0, but a pass turns a -0 velocity into
    // +0, and a zero move turns a -0 coordinate into +0 whenever nothing
    // blocks it — so a BLOCKED creature at -0 must keep taking full passes,
    // or it would keep the -0 once freed
    ctx.loadPuzzle('elevation-basic');
    // Two bodies in one place (a unison: no pull between them): every pass
    // of each is blocked by the other. (A creature inside a gate's box is
    // no longer wedged: it may move out, or across at the same depth.)
    const at = { x: 0, y: 0, z: 10 * WORLD_SCALE };
    const blocker = ctx.addCreature({ position: { ...at } });
    const creature = ctx.addCreature({ position: { ...at } });
    await ctx.tick(48);

    creature.velocity.x = -0;
    await ctx.tick(16);
    expect(creature.velocity).toEqual({ x: 0, z: 0 });

    creature.position.x = -0;
    await ctx.tick(48);
    expect(Object.is(creature.position.x, -0)).toBe(true);

    ctx.getEntityManager().remove(blocker.id);
    await ctx.tick(16);
    expect(Object.is(creature.position.x, 0)).toBe(true);
  });
});

/**
 * Creature look: ball lightning (DESIGN.md "Creature look"). A silent
 * creature is a subtle bubble; while any of its notes sounds it is lit,
 * brightest at each onset; its colour is Messiaen's colour of the harmony
 * around it, heard by the harmony-force rule (its OWN audibleRange).
 */
/* eslint-disable import/first -- section header for the suite below; imports
   are hoisted by babel-jest so the placement is cosmetic */
import { messiaenColour, triadColour, triadLight } from 'core/messiaenColour';
/* eslint-enable import/first */

describe('Creature look (ball lightning)', () => {
  const C = 0;
  const D = 2;
  const E = 4;

  // Real timers: the look follows notes that are SOUNDING, which needs the
  // instrument's own timers to run between game-loop updates (see the
  // movement suites above)
  const realTimeUpdate = async (testCtx, durationMs, stepMs = 16) => {
    const steps = Math.ceil(durationMs / stepMs);
    const entityManager = testCtx.getEntityManager();
    for (let i = 0; i < steps; i += 1) {
      const dt = stepMs / 1000;
      const clock = testCtx.getMusicalClock();
      if (clock) clock.update(dt);
      entityManager.update(dt);
      // eslint-disable-next-line no-promise-executor-return
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
  };

  beforeEach(() => {
    jest.useRealTimers();
    ctx.stopSinging();
  });

  afterEach(() => {
    ctx.stopSinging();
    jest.useFakeTimers();
  });

  it('is an unlit bubble before it has sung', () => {
    ctx.loadPuzzle('creature-singing-timing');
    const creature = ctx.getCreatures()[0];
    expect(creature.look.glow).toBe(0);
  });

  it('lights up while its note sounds', async () => {
    // D4 quarter note (125ms at 480 BPM), sung at beat 0
    ctx.loadPuzzle('creature-singing-timing');
    const creature = ctx.getCreatures()[0];

    await realTimeUpdate(ctx, 48);

    expect(creature.look.glow).toBeGreaterThan(0.5);
  }, 10000);

  it('fades back toward the bubble once it falls silent', async () => {
    // The quarter note ends at ~125ms; the next song is not until beat 8
    // (1000ms), so by ~800ms the creature has been silent a long while
    ctx.loadPuzzle('creature-singing-timing');
    const creature = ctx.getCreatures()[0];

    await realTimeUpdate(ctx, 48);
    const lit = creature.look.glow;
    await realTimeUpdate(ctx, 750);

    expect(creature.look.glow).toBeLessThan(0.1);
    expect(creature.look.glow).toBeLessThan(lit / 5);
  }, 10000);

  it('flares at the onset of a note, then settles while the note holds', async () => {
    // C4 whole note (500ms at 480 BPM)
    ctx.loadPuzzle('creature-consonance');
    const creature = ctx.getCreatures()[0];

    await realTimeUpdate(ctx, 32);
    const atOnset = creature.look.glow;
    await realTimeUpdate(ctx, 176);
    const holding = creature.look.glow;

    expect(holding).toBeGreaterThan(0.5); // still lit: the note holds
    expect(atOnset).toBeGreaterThan(holding + 0.1);
  }, 10000);

  it('takes its colour from the harmony around it, not just its own note', async () => {
    // E4 alone would glow E major red; sung against a C4 neighbour (within
    // its own range) the harmony is C major — white
    ctx.loadPuzzle('creature-two-creatures-harmony');
    const eCreature = ctx.getCreatures().find((c) => c.song[0].pitch === 'E4');

    await realTimeUpdate(ctx, 48);

    expect(eCreature.look.harmonyColour.main).toBe(triadColour(C, 'major'));
    expect(eCreature.look.harmonyColour.main).not.toBe(triadColour(E, 'major'));
  }, 10000);

  it('shows a dissonant added note as a reflection colour', async () => {
    // The creature sings C4; the player plays D4 nearby: C stays the tonal
    // core (white); D, with no partner in the chord, reflects its own
    // resonance (D major's green) and the dissonance flickers
    ctx.loadPuzzle('creature-consonance');
    const creature = ctx.getCreatures()[0];
    ctx.startSinging([{ pitch: 'D4', length: '1/1' }], 480);

    await realTimeUpdate(ctx, 48);

    expect(creature.look.harmonyColour.main).toBe(triadColour(C, 'major'));
    expect(creature.look.harmonyColour.reflections).toEqual([triadLight(D, 'major')]);
    expect(creature.look.harmonyColour.dissonance).toBeGreaterThan(0);
  }, 10000);

  it('ignores sounds beyond its own audible range', async () => {
    // Same D4 from the player, but the player stands beyond the creature's
    // range (30): the creature hears only itself — a lone C, no reflection
    ctx.loadPuzzle('creature-consonance');
    const creature = ctx.getCreatures()[0];
    ctx.setPlayerPosition({ x: creature.position.x + 40, y: 0, z: creature.position.z });
    ctx.startSinging([{ pitch: 'D4', length: '1/1' }], 480);

    await realTimeUpdate(ctx, 48);

    expect(creature.look.harmonyColour.main).toBe(triadColour(C, 'major'));
    expect(creature.look.harmonyColour.reflections).toEqual([]);
  }, 10000);

  // What one creature's look draws (its values, as bound into the shared
  // body material just before its draw)
  const drawn = (creature) => {
    creature.look.body.onBeforeRender();
    const { uniforms } = creature.look.body.material;
    return {
      main: uniforms.uMain.value.clone(),
      lum: uniforms.uLum.value,
      flicker: uniforms.uFlicker.value,
      fleck: uniforms.uFleckW.value,
      rainbow: uniforms.uRainbow.value,
    };
  };
  const saturation = (v) => Math.max(v.x, v.y, v.z) - Math.min(v.x, v.y, v.z);

  it('a lone note glows paler than the same colour inside a chord', () => {
    ctx.loadPuzzle('creature-two-creatures-harmony');
    const [lone, chord] = ctx.getCreatures();
    lone.look.noteOn();
    lone.look.update(0.016, true, messiaenColour({ ownNotes: [64] })); // E alone
    chord.look.noteOn();
    chord.look.update(0.016, true, messiaenColour({ ownNotes: [64, 68, 71] })); // E major

    expect(lone.look.harmonyColour.main).toBe(chord.look.harmonyColour.main); // E major red
    expect(saturation(drawn(lone).main)).toBeLessThan(saturation(drawn(chord).main));
  });

  it('blooms into its flecks and sparkle only in harmony: a lone F# barely sparkles', () => {
    ctx.loadPuzzle('creature-two-creatures-harmony');
    const [lone, chord] = ctx.getCreatures();
    lone.look.noteOn();
    lone.look.update(0.016, true, messiaenColour({ ownNotes: [66] })); // F# alone
    chord.look.noteOn();
    chord.look.update(0.016, true, messiaenColour({ ownNotes: [66, 70, 73] })); // F# major

    expect(drawn(chord).rainbow).toBe(1);
    expect(drawn(lone).rainbow).toBeLessThan(0.2);
    expect(drawn(lone).fleck).toBeLessThan(drawn(chord).fleck);
  });

  it('flares the complementary fringe only while the harmony is dissonant', () => {
    ctx.loadPuzzle('creature-consonance');
    const creature = ctx.getCreatures()[0];
    const dissonant = messiaenColour({ ownNotes: [64, 68, 71, 74] }); // E7
    const consonant = messiaenColour({ ownNotes: [64, 68, 71] }); // E major
    creature.look.noteOn();
    // It bursts out and goes out: over a few seconds it must burst
    let brightest = 0;
    for (let i = 0; i < 300; i += 1) {
      creature.look.update(0.016, true, dissonant);
      brightest = Math.max(brightest, drawn(creature).flicker);
    }
    expect(brightest).toBeGreaterThan(0);

    for (let i = 0; i < 120; i += 1) creature.look.update(0.016, true, consonant);
    // Exactly 0, not merely small: the shader skips the fringe at 0
    expect(drawn(creature).flicker).toBe(0);
  });

  it('takes a first light at its register, then eases with it', () => {
    ctx.loadPuzzle('creature-consonance');
    const creature = ctx.getCreatures()[0];
    const harmony = messiaenColour({ ownNotes: [72, 76, 79] });
    creature.look.noteOn();
    creature.look.update(0.016, true, harmony, 1.2);
    expect(drawn(creature).lum).toBeCloseTo(1.2, 5); // high voice: lighter at once

    creature.look.update(0.016, true, harmony, 0.8);
    const easing = drawn(creature).lum;
    expect(easing).toBeLessThan(1.2);
    expect(easing).toBeGreaterThan(0.8);
  });

  // Rendering: ONE body and ONE halo material serve every creature (portal
  // passes re-derive a material's program at each pass switch, so per-
  // creature materials multiplied that work); each mesh writes its own
  // creature's values into the shared material just before three draws it.
  it('every creature draws with the same body and halo materials', () => {
    ctx.loadPuzzle('creature-two-creatures-harmony');
    const [a, b] = ctx.getCreatures();
    expect(a.look.body.material).toBe(b.look.body.material);
    expect(a.look.halo.material).toBe(b.look.halo.material);
    expect(a.look.body.material).not.toBe(a.look.halo.material);
  });

  it('each creature still draws in its own state through the shared material', () => {
    ctx.loadPuzzle('creature-two-creatures-harmony');
    const [lit, silent] = ctx.getCreatures();
    lit.look.noteOn();
    lit.look.update(0.016, true, { main: triadColour(E, 'major'), reflections: [] });
    silent.look.update(0.016, false, null);
    const { uniforms } = lit.look.body.material;

    // three calls each mesh's onBeforeRender right before drawing it
    silent.look.body.onBeforeRender();
    const silentDraw = { excite: uniforms.uExcite.value };
    lit.look.body.onBeforeRender();
    const litDraw = { excite: uniforms.uExcite.value, main: uniforms.uMain.value.clone() };
    silent.look.body.onBeforeRender();
    const silentAgain = { excite: uniforms.uExcite.value };

    expect(silentDraw.excite).toBe(0); // a bubble (it reads no colour)
    expect(litDraw.excite).toBe(1);
    expect(litDraw.main.x).toBeGreaterThan(litDraw.main.y); // E major is red
    expect(silentAgain.excite).toBe(0);
  });

  it('removing one creature leaves the shared look intact for the rest', () => {
    ctx.loadPuzzle('creature-two-creatures-harmony');
    const [gone, stays] = ctx.getCreatures();
    const { body, halo } = stays.look;
    const freed = [body.material, halo.material, body.geometry, halo.geometry].map((resource) =>
      jest.spyOn(resource, 'dispose')
    );

    gone.dispose();

    freed.forEach((spy) => expect(spy).not.toHaveBeenCalled());
  });
});

/**
 * A creature leaving the world (its area disposed: pruned, or the whole
 * world torn down) sings nothing more and lets go of the lines it built
 * (resound-sound's Theremin). Its wavetable (~0.6 MB in Chrome) is shared by
 * every creature of its warmth, and stays with the context.
 */
/* eslint-disable import/first -- section header for the suite below; imports
   are hoisted by babel-jest so the placement is cosmetic */
import { audioContextManager, Theremin } from 'resound-sound';
import PortalManager from 'core/PortalManager';
/* eslint-enable import/first */

describe('A creature leaving the world', () => {
  const PHRASE = [
    { pitch: 'C4', length: '1/4' },
    { pitch: 'E4', length: '1/4' },
    { pitch: 'G4', length: '1/4' },
  ];

  // Every object reachable from a root through own properties, Map and Set
  // entries: what a garbage collector keeps alive while the root lives (the
  // AudioContext is shared, not the creature's)
  const reachableFrom = (root) => {
    const context = audioContextManager.getContext();
    const seen = new Set();
    const visit = (value) => {
      if (value === null || typeof value !== 'object' || value === context || seen.has(value)) {
        return;
      }
      seen.add(value);
      if (value instanceof Map) value.forEach((entry, key) => [key, entry].forEach(visit));
      if (value instanceof Set) value.forEach(visit);
      if (!ArrayBuffer.isView(value)) Object.values(value).forEach(visit);
    };
    visit(root);
    return seen;
  };

  const sungBy = (creature) =>
    ctx
      .getEmittedNotes()
      .filter((note) => note.source === creature.id)
      .map((note) => note.pitch);

  // A world creature that has just sung the first note of PHRASE: its play
  // loop is asleep until the next (a ctx.tick would play the song out)
  function midPhrase() {
    ctx.loadPuzzle('recording-basic');
    const creature = ctx.addCreature({ song: PHRASE, interval: 8 });
    creature.sing();
    expect(sungBy(creature)).toEqual(['C4']);
    return creature;
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('sings nothing more once its world is torn down mid-song', async () => {
    const creature = midPhrase();
    const oscillators = jest.spyOn(audioContextManager.getContext(), 'createOscillator');

    PortalManager.reset(); // leaving for the menu
    await jest.advanceTimersByTimeAsync(2000); // the rest of its phrase, and more

    // A stop() let E4 out after its world was gone, into whatever came next
    expect(sungBy(creature)).toEqual(['C4']);
    expect(oscillators).not.toHaveBeenCalled();
  });

  it('lets go of the lines it built when its area goes', () => {
    const context = audioContextManager.getContext();
    const create = context.createOscillator.bind(context);
    const oscillators = [];
    jest.spyOn(context, 'createOscillator').mockImplementation(() => {
      const oscillator = create();
      oscillators.push(oscillator);
      return oscillator;
    });
    const creature = midPhrase();
    // (The walk does reach the line it is singing on while it lives)
    expect(oscillators.some((node) => reachableFrom(creature.instrument).has(node))).toBe(true);

    PortalManager.reset();

    const left = reachableFrom(creature.instrument);
    expect(oscillators.filter((node) => left.has(node))).toEqual([]);
  });

  it('shares one wavetable among creatures of one warmth, however often they sing', async () => {
    Theremin.forgetSharedAudio(audioContextManager.getContext());
    const waves = jest.spyOn(audioContextManager.getContext(), 'createPeriodicWave');
    const voice = {
      warmth: 0.9,
      vibratoRate: 5.2,
      vibratoDepth: 10,
      attack: 0.024,
      glide: 0.008,
      spark: 1,
    };
    // The harness's sandbox: built without prewarming, so they build their own
    const creatures = ['C4', 'G4'].map((pitch) =>
      ctx.addCreature({ song: [{ pitch, length: '1/4' }, PHRASE[1]], interval: 4, voice })
    );

    await ctx.advanceBeats(12);

    creatures.forEach((creature) => expect(sungBy(creature).length).toBeGreaterThanOrEqual(6));
    expect(waves).toHaveBeenCalledTimes(1);
  });
});

/**
 * Drawn into the pole (core/AbsorbManager): the body's vertex shader pulls
 * every point into the tip, nearest first — suckPoint is its JS twin
 * (CreatureLook's SUCK_GLSL). A teardrop stretched to the tip, never a
 * sphere shrinking where it stands. The halo and the light it throws go
 * with it.
 */
/* eslint-disable import/first -- section header (babel-jest hoists imports) */
import CreatureLook, { suckPoint } from 'entities/CreatureLook';
/* eslint-enable import/first */

describe('A creature drawn into the pole', () => {
  const TIP = { x: 0, y: 0, z: 1.05 }; // just off the near surface (+z faces the eye)

  // Points over the unit sphere
  const sphere = [];
  for (let i = 0; i <= 12; i += 1) {
    for (let j = 0; j < 16; j += 1) {
      const theta = (Math.PI * i) / 12;
      const phi = (2 * Math.PI * j) / 16;
      sphere.push({
        x: Math.sin(theta) * Math.cos(phi),
        y: Math.sin(theta) * Math.sin(phi),
        z: Math.cos(theta),
      });
    }
  }
  const drawn = (s) => sphere.map((p) => suckPoint(p, TIP, s, {}));
  const along = (points) => points.map((p) => p.z);
  const girth = (p) => Math.hypot(p.x, p.y);

  it('is the creature untouched before the pole draws, and all in the tip at the end', () => {
    drawn(0).forEach((p, i) => expect(p).toEqual(sphere[i]));
    drawn(1).forEach((p) => {
      expect(p.x).toBeCloseTo(TIP.x);
      expect(p.y).toBeCloseTo(TIP.y);
      expect(p.z).toBeCloseTo(TIP.z);
    });
  });

  it('draws the side nearest the tip first and the far side last', () => {
    const near = { x: 0, y: 0.6, z: 0.8 };
    const far = { x: 0, y: 0.6, z: -0.8 };
    const gap = (p) => Math.hypot(p.x - TIP.x, p.y - TIP.y, p.z - TIP.z);

    const nearAt = suckPoint(near, TIP, 0.35, {});
    const farAt = suckPoint(far, TIP, 0.35, {});

    expect(gap(nearAt) / gap(near)).toBeLessThan(0.35); // most of the way in
    expect(gap(farAt) / gap(far)).toBeGreaterThan(0.75); // barely started
  });

  it('pulls into a teardrop pointing at the tip, its far side still round: never a shrink', () => {
    const points = drawn(0.4);
    const zs = along(points);
    const nearTip = points.filter((p) => p.z > 0.8);
    const middle = points.filter((p) => Math.abs(p.z) < 0.2);

    expect(Math.max(...zs)).toBeGreaterThan(1); // it reaches the tip
    // ...narrowing into a funnel there, while the far half keeps its girth
    // (a shrink, about any point, narrows all of it alike)
    expect(Math.max(...nearTip.map(girth))).toBeLessThan(Math.max(...middle.map(girth)) * 0.6);
    expect(Math.max(...points.map(girth))).toBeGreaterThan(0.8);
  });

  it('travels toward the tip as a whole, not only its near cap', () => {
    const centroid = (points) => points.reduce((sum, p) => sum + p.z, 0) / points.length;

    expect(centroid(drawn(0.25))).toBeGreaterThan(0.05);
    expect(centroid(drawn(0.6))).toBeGreaterThan(centroid(drawn(0.25)) + 0.2);
    expect(centroid(drawn(0.9))).toBeGreaterThan(centroid(drawn(0.6)));
  });

  it('takes its halo and the light it throws with it', () => {
    const look = new CreatureLook(1);
    look.noteOn();
    look.update(0.016, true, null);
    const strength = () => look.lightInto(new Float32Array(4), new Float32Array(3), 0);
    const lit = strength();

    look.setSuck(0.5, { x: 0, y: 1.3, z: 1.1 });
    expect(strength()).toBeCloseTo(lit * 0.5);
    expect(look.body.frustumCulled).toBe(false); // it reaches out of its sphere

    look.setSuck(1, { x: 0, y: 1.3, z: 1.1 });
    expect(strength()).toBe(0);
    expect(look.halo.visible).toBe(false);

    look.setSuck(0);
    expect(strength()).toBeCloseTo(lit);
    expect(look.body.frustumCulled).toBe(true);
  });
});
