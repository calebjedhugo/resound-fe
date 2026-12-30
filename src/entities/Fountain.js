import * as THREE from 'three';
import gameState from 'core/GameState';
import ListeningManager from 'core/ListeningManager';
import SongMatcher from 'core/SongMatcher';
import { evaluatePhrasesCached } from 'core/phraseMatching';
import ProgressManager from 'core/ProgressManager';
import { Fountain as FountainInstrument } from 'resound-sound';
import { worldNow } from 'core/worldTime';
import { soundDistance } from 'core/soundPath';
import NotationDisplay from 'ui/NotationDisplay';
import Entity from 'entities/Entity';

class Fountain extends Entity {
  // How long heard notes stay eligible for matching (must comfortably exceed
  // the longest target phrase at the slowest supported tempo)
  static CAPTURE_RETENTION_MS = 30000;

  constructor(position, data = {}) {
    super('fountain', position, data);

    // Validate required data — accept flat array or voices object
    const validArray = Array.isArray(data.song) && data.song.length > 0;
    const validVoices = data.song && !Array.isArray(data.song) && Array.isArray(data.song.voices);
    if (!validArray && !validVoices) {
      throw new Error('Fountain requires a song array');
    }

    this.requiredSong = data.song;
    // Meter/key drive the notation's measure barlines (see NotationDisplay).
    this.timeSignature = data.timeSignature;
    this.keySignature = data.keySignature;
    this.audibleRange = data.audibleRange || 15; // Same as creatures by default
    this.isComplete = false;
    this.isActivated = false; // Once activated, no repeat

    // Listening state
    this.capturedNotes = [];
    this.listeningStartTime = worldNow();

    // Fountain instrument for playing solution song
    this.instrument = new FountainInstrument(this.id);
    this.instrument.sourcePosition = this.position;

    // Set up note callback to emit to ListeningManager (for gates/fountains)
    this.instrument.noteCallback = (noteEvent) => {
      // Tag the emitting area so seam routing applies the doorway model
      noteEvent.sourceArea = this.area;
      ListeningManager.emitNote(noteEvent);
    };

    this.createMesh();
    this._createNotationDisplay();

    // Register with ListeningManager
    ListeningManager.registerListener(this);
  }

  /**
   * Mesh-only basin look (no entity, no listeners).
   * @param {{x:number, y:number, z:number}} position - base world position
   */
  static buildBasinMesh(position) {
    // Landmark-sized fountain: dark stone, near-neutral like the world
    // around it (DESIGN.md "Entity look": fountains get only what keeps
    // them in the theme — they are likely to be cut)
    const geometry = new THREE.CylinderGeometry(1.5, 1.5, 2.5, 16);
    const material = new THREE.MeshStandardMaterial({
      color: 0x272c36,
      roughness: 0.3,
      metalness: 0.4,
      emissive: 0x0d111a,
      emissiveIntensity: 0.4,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(position.x, position.y + 1.25, position.z);
    return mesh;
  }

  createMesh() {
    this.mesh = Fountain.buildBasinMesh(this.position);
  }

  _createNotationDisplay() {
    this.notationDisplay = new NotationDisplay({
      song: this.requiredSong,
      entityType: 'fountain',
      timeSignature: this.timeSignature,
      keySignature: this.keySignature,
    });
    for (const noteMesh of this.notationDisplay.meshes) {
      this.mesh.add(noteMesh);
    }
  }

  /**
   * Callback for when a note is played (from ListeningManager)
   * @param {Object} noteEvent - { pitch, length, timestamp, source, sourcePosition }
   */
  onNoteCaptured(noteEvent) {
    if (this.isActivated) return; // Already activated, ignore

    // A sound carries as far as its source's audible range (fall back to our
    // own range for sources that don't declare one). Sound from another area
    // arrives via the doorway: sourcePosition is the door on OUR side and
    // extraDistance is the source->partner-gate leg (+ closed-door leak).
    const distance =
      (noteEvent.extraDistance || 0) +
      soundDistance(this.area, this.position, noteEvent.sourcePosition);
    if (distance > (noteEvent.sourceRange ?? this.audibleRange)) return; // Too far, ignore

    // Capture the note
    this.capturedNotes.push(noteEvent);
  }

  /**
   * Update fountain state - check for song match
   */
  update(_deltaTime) {
    this._updateMismatchFlash();
    if (this.isActivated) return; // Already activated

    // Sliding window: forget notes older than the retention period. (A hard
    // periodic wipe used to split playbacks that straddled the boundary,
    // making slow-tempo solutions impossible.)
    const cutoff = worldNow() - Fountain.CAPTURE_RETENTION_MS;
    if (this.capturedNotes.length > 0 && this.capturedNotes[0].timestamp < cutoff) {
      this.capturedNotes = this.capturedNotes.filter((n) => n.timestamp >= cutoff);
      // Everything before the cutoff is now unknowable — matching must not
      // mistake forgotten notes for silence (a trimmed take once left a
      // cycle-aligned remnant that "matched" with phantom leading silence)
      this._trimHorizonMs = cutoff;
    }

    // Check if we have captured notes to process
    if (this.capturedNotes.length === 0) return;

    // Segment everything heard into silence-delimited phrases; a COMPLETED
    // phrase must equal the target exactly (rotated/over-long takes fail;
    // stale earlier sounds are their own phrases and don't interfere).
    // (Re-judged only when the verdict could have changed.)
    const result = evaluatePhrasesCached(this);
    if (result === true) {
      this.activate();
    } else if (result === 'mismatch') {
      this._flashMismatch();
    }
  }

  /** Brief red pulse when a completed phrase failed to match (wordless feedback). */
  _flashMismatch() {
    if (!this.mesh || !this.mesh.material) return;
    if (!this._mismatchFlashUntil) {
      this._savedEmissive = this.mesh.material.emissive.getHex();
      this._savedEmissiveIntensity = this.mesh.material.emissiveIntensity;
    }
    this._mismatchFlashUntil = Date.now() + 600;
    this.mesh.material.emissive.setHex(0xaa1111);
    this.mesh.material.emissiveIntensity = 1.0;
  }

  _updateMismatchFlash() {
    if (!this._mismatchFlashUntil) return;
    if (Date.now() > this._mismatchFlashUntil) {
      this._mismatchFlashUntil = null;
      if (this.mesh && this.mesh.material && !this.isActivated) {
        this.mesh.material.emissive.setHex(this._savedEmissive);
        this.mesh.material.emissiveIntensity = this._savedEmissiveIntensity;
      }
    }
  }

  /** Latched: activated for good, its staff gone, pale and lit from within. */
  _latch() {
    this.isActivated = true;
    this.isComplete = true;

    // Hide notation
    if (this.notationDisplay) {
      this.notationDisplay.hide();
    }

    // Update visual appearance
    this.mesh.material.color.setHex(0xc9d2e4); // pale, lit from within, when activated
    this.mesh.material.emissive.setHex(0x55607a);
    this.mesh.material.emissiveIntensity = 1.0; // Bright glow
    this.mesh.material.needsUpdate = true; // Force material update
  }

  /** What it has become, for core/WorldMemory: activated or not. */
  saveState() {
    return { isActivated: this.isActivated };
  }

  /**
   * Built again from saveState: an activated fountain stays activated —
   * latched and lit, its song not played again (it was heard once).
   */
  restoreState(state) {
    if (state.isActivated && !this.isActivated) this._latch();
  }

  /**
   * Activate the fountain (correct song was played)
   */
  async activate() {
    if (this.isActivated) return;

    this._latch();

    // Hush the creatures IN OUR AREA so the fountain plays alone (a neighbor
    // fountain latching behind a doorway must not silence the player's
    // area). Not other fountains: one only sounds in its own activate(), so
    // hushing it would only silence its song. Creatures set their volume
    // every frame, so they hold the hush themselves while hushCount > 0.
    const areaEntities = this.area ? this.area.entities : gameState.entities;
    const hushed = areaEntities.filter((entity) => entity.type === 'creature');
    const savedVolumes = new Map();
    hushed.forEach((entity) => {
      savedVolumes.set(entity, entity.instrument.volumeMultiplier);
      entity.hushCount = (entity.hushCount || 0) + 1;
      entity.instrument.updateVolume(0);
    });

    try {
      // Play the solution song with Fountain instrument (flatten voices format for playback)
      await this.instrument.play({
        data: SongMatcher.flattenSong(this.requiredSong),
        tempo: gameState.musicalClock?.tempo || 120,
        basis: 4,
      });
    } finally {
      // Restore their volumes (a creature's next frame sets its own), even
      // after a song that failed: a stuck hushCount hushes them for good
      savedVolumes.forEach((volume, entity) => {
        entity.hushCount -= 1;
        if (entity.hushCount === 0) entity.instrument.updateVolume(volume);
      });
    }

    // Mark OUR puzzle as complete (a fountain always completes the puzzle it
    // lives in, even when activated through a doorway) — but only pause the
    // game when the player is actually in this area
    const puzzle = this.area ? this.area.puzzle : gameState.currentPuzzle;
    if (puzzle) {
      ProgressManager.markPuzzleComplete(puzzle.id);

      const playerHere = !this.area || this.area === gameState.activeArea;
      if (playerHere && gameState.stateMachine) {
        gameState.stateMachine.setState('PAUSED');
      }
    }
  }

  dispose() {
    // A song still playing goes with the fountain (a stop() would let one
    // more note of it out)
    if (this.instrument) {
      this.instrument.dispose();
    }
    if (this.notationDisplay) {
      this.notationDisplay.dispose();
    }
    // Unregister from listening manager
    ListeningManager.unregisterListener(this);
    super.dispose();
  }
}

export default Fountain;
