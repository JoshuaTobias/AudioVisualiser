import numpy as np
import librosa
import soundfile as sf
from scipy.ndimage import uniform_filter1d

# Chromatic scale from A; octave boundary is at C (scientific pitch notation)
NOTE_NAMES = ['A', 'A#', 'B', 'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#']


def piano_label(index):
    """Return the piano key name for a 0-based index (0=A0, 83=G#7)."""
    name = NOTE_NAMES[index % 12]
    octave = index // 12 if index % 12 < 3 else index // 12 + 1
    return f"{name}{octave}"


def compute_key_magnitudes(audio_path, fps=60, n_keys=84, threshold=0.15, window_seconds=0.25):
    """
    Analyse audio and return an (num_frames, n_keys) float32 array in [0, 1].

    Uses a Constant-Q Transform so each column aligns exactly with one piano
    semitone: column 0 = A0 (27.5 Hz), column 83 = G#7 (~3322 Hz).

    Magnitudes are converted to dB, then linearly mapped from a -60 dB floor
    to 0 dB peak → [0, 1]. A rolling average over `window_seconds` is applied
    per key to smooth rapid fluctuations, then values below `threshold` are
    zeroed out to suppress residual noise.
    """
    y, sr = librosa.load(audio_path, sr=None, mono=True)
    hop_length = max(1, sr // fps)

    C = librosa.cqt(
        y,
        sr=sr,
        hop_length=hop_length,
        fmin=librosa.note_to_hz('A0'),
        n_bins=n_keys,
        bins_per_octave=12,
    )

    magnitude = np.abs(C)                                      # (n_keys, frames)
    mag_db = librosa.amplitude_to_db(magnitude, ref=np.max)    # peak = 0 dB
    floor_db = -60.0
    normalized = np.clip((mag_db - floor_db) / (-floor_db), 0.0, 1.0)

    # Rolling average over window_seconds along the time axis
    window_frames = max(1, int(fps * window_seconds))
    normalized = uniform_filter1d(normalized, size=window_frames, axis=1, mode='nearest')

    # Square to suppress weaker amplitudes relative to stronger ones
    normalized = normalized ** 2

    # Per-frame normalisation: loudest key each frame becomes 1
    frame_max = normalized.max(axis=0, keepdims=True)          # (1, frames)
    frame_max = np.maximum(frame_max, 1e-8)
    normalized = normalized / frame_max

    normalized[normalized < threshold] = 0.0

    return normalized.T.astype(np.float32)                     # (frames, n_keys)


def trim_audio(audio_path, duration, output_path):
    """Write the first `duration` seconds of audio to output_path as WAV."""
    y, sr = librosa.load(audio_path, sr=None, mono=True, duration=duration)
    sf.write(output_path, y, sr)


# ---------------------------------------------------------------------------
# MIDI utilities
# ---------------------------------------------------------------------------

def compute_midi_magnitudes(midi_path, fps=30, n_keys=84):
    """
    Parse a MIDI file and return an (num_frames, n_keys) float32 array in [0, 1].

    Uses the piano roll representation: each cell is the note velocity / 127,
    or 0 if the note is not active. Column ordering matches compute_key_magnitudes:
    col 0 = A0 (MIDI 21), col 83 = G#7 (MIDI 104).

    Returns (magnitudes, duration_seconds).
    """
    import pretty_midi
    pm = pretty_midi.PrettyMIDI(midi_path)

    # piano_roll: (128, n_frames) with velocities 0-127 sampled at `fps` Hz
    piano_roll = pm.get_piano_roll(fs=fps)

    midi_start = 21          # A0
    midi_end   = midi_start + n_keys   # G#7 + 1 = 105

    key_roll = piano_roll[midi_start:midi_end, :]  # (84, n_frames)
    normalized = (key_roll / 127.0).astype(np.float32)

    duration = pm.get_end_time()
    return normalized.T, duration   # (n_frames, 84), float


def midi_to_audio(midi_path, output_path, soundfont_path, sample_rate=44100):
    """
    Render a MIDI file to a WAV file via FluidSynth (called as a subprocess).

    Requires:
      - FluidSynth binary on PATH  (https://www.fluidsynth.org/)
      - A General MIDI soundfont (.sf2)

    Returns True on success, False if FluidSynth is unavailable.
    """
    try:
        from midi2audio import FluidSynth
        fs = FluidSynth(sound_font=soundfont_path, sample_rate=sample_rate)
        fs.midi_to_audio(midi_path, output_path)
        return True
    except Exception as e:
        print(f"[midi_to_audio] Could not render audio: {e}")
        return False
