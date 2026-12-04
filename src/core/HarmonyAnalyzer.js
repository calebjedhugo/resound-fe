/**
 * HarmonyAnalyzer - Analyzes harmonic relationships between notes
 * Used for creature behavior (follow consonant sounds, flee dissonant sounds)
 */
import { midiOf } from 'core/pitch';

class HarmonyAnalyzer {
  /**
   * Convert pitch notation to MIDI number (core/pitch: any spelling, single
   * or double accidentals; 'E#4' = 65, 'Cb4' = 59)
   * @param {string} pitch - E.g., "C4", "A#5", "Bb3", "E#4", "F##4"
   * @returns {number} MIDI number (C4 = 60); middle C for a malformed pitch
   */
  static pitchToMidi(pitch) {
    const midi = midiOf(pitch);
    if (!Number.isFinite(midi)) {
      console.error(`Invalid pitch notation: ${pitch}`);
      return 60; // Default to middle C
    }
    return midi;
  }

  /**
   * Calculate interval between two pitches in semitones
   * Reduces to octave equivalent (0-11)
   * @param {string} pitch1 - First pitch
   * @param {string} pitch2 - Second pitch
   * @returns {number} Interval in semitones (0-11)
   */
  static calculateInterval(pitch1, pitch2) {
    const midi1 = this.pitchToMidi(pitch1);
    const midi2 = this.pitchToMidi(pitch2);
    const interval = Math.abs(midi1 - midi2);

    // Reduce to octave equivalent (0-11)
    return interval % 12;
  }

  /**
   * Classify interval as perfect, consonant, or dissonant
   * @param {number} semitones - Interval in semitones (0-11)
   * @returns {'perfect' | 'consonant' | 'dissonant'}
   */
  static classifyInterval(semitones) {
    // Perfect intervals: Unison (0), Perfect 4th (5), Perfect 5th (7)
    if (semitones === 0 || semitones === 5 || semitones === 7) {
      return 'perfect';
    }

    // Consonant intervals: Minor 3rd (3), Major 3rd (4), Minor 6th (8), Major 6th (9)
    if (semitones === 3 || semitones === 4 || semitones === 8 || semitones === 9) {
      return 'consonant';
    }

    // Dissonant intervals: Minor 2nd (1), Major 2nd (2), Tritone (6), Minor 7th (10), Major 7th (11)
    return 'dissonant';
  }
}

export default HarmonyAnalyzer;
