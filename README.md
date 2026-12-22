# Spiral Note Visualiser

A live music visualiser that runs in the browser. It listens to any audio —
another browser tab, your microphone, or an audio file — works out which notes
are being played, and lights them up on a spiral of the 84 keys from A0 to G#7.

Each turn of the spiral is one octave and each of its 12 segments is one key,
so the same note in different octaves lines up along a ray from the centre.
Chords, scales and melodies make recognisable shapes, and it works with any
instrument, not only piano.

![The visualiser playing a song, with the menu open](docs/screenshots/interface.jpg)

| | |
|:---:|:---:|
| ![Rings view](docs/screenshots/rings.jpg) | ![Heatmap view](docs/screenshots/heatmap.jpg) |
| **Rings**, in Notes mode: one segment per detected note, with the notes listed underneath | **Heatmap**, in Spectrum mode with the Pitch height colours: keys and octaves blend into one field |
| ![Grid view](docs/screenshots/grid.jpg) | ![Spectrum mode](docs/screenshots/spectrum.jpg) |
| **Grid**, with Blend layers on: each column is one key, and its octaves join up | **Spectrum** mode with Smooth on and the spiral line hidden |

The project started as a [Manim](https://www.manim.community/) script
(`spiral.py`) that rendered the spiral as a video from a MIDI file. The web
version does the same thing in real time from ordinary audio.

## Running it

No build step or install is needed: it is a static page with no dependencies.

1. Serve the project folder with any local web server, for example:
   ```
   python -m http.server 8000
   ```
2. Open <http://localhost:8000/web/> in **Chrome** or **Edge**.

A server is needed rather than opening the file directly, because browsers only
allow audio capture on `http://localhost` or `https://` pages. It can also be
hosted as-is on any static host, such as GitHub Pages.

## Using it

### Choose an audio source

| Button | What it listens to |
|---|---|
| **Tab audio** | Another browser tab, such as YouTube or Spotify. Pick the tab in the share dialog and make sure its option to share tab audio is turned on. Chrome and Edge only. |
| **Mic** | Your microphone, for a live instrument or singing. |
| **File** | An audio file from your computer, played with the built-in player. |

### Modes

- **Notes** finds the notes actually being played. It removes the overtones an
  instrument produces, so a single piano note lights one key rather than a
  cluster.
- **Spectrum** shows every frequency unfiltered, scaled to the loudest sound.
  It is closer to the raw sound and good for voices, drums and dense mixes.
  *Dynamic range* sets how quiet a sound can be and still show; *Detail* splits
  each key into finer frequency bands.

### Views

- **Rings**: the segmented spiral, one segment per key.
- **Heatmap**: the same spiral as one continuous field. Brightness and colour
  blend smoothly between neighbouring keys and between octaves of the same key.
- **Grid**: a heatmap with the 12 keys across and the 7 octaves going up.

### Colours and display

- **Colour schemes:**
  - **Chromatic wheel**: every C is the same colour in every octave.
  - **Circle of fifths**: related keys get neighbouring colours.
  - **Scriabin**: the composer's own colour keyboard.
  - **Pitch height**: colour runs from the lowest note to the highest. Click the
    colours under the scheme to choose your own.
  - **Aurora** and **Monochrome**.
- **Smooth**: blends each segment into its neighbours.
- **Tint**: faintly shows the colours of unlit keys.
- **Spiral**: shows or hides the spiral line.
- **Disco**: keeps cycling the colours round the colour wheel.
- **Blend layers**: spreads each note into the same note in the octaves around
  it.
- **Brightness**:
  - *loudness*: louder notes are brighter.
  - *fixed*: every note shows at full brightness.
  - *centre → edge*: inner rings are brighter than outer ones.
- **Reverse**: puts the highest notes at the centre.
- **Labels**: shows or hides the note names.

### Recording

**Record video** saves the visualiser together with the audio it is showing as
an MP4 file (or WebM, in browsers that cannot record MP4). Choose a quality
preset first, from *Maximum* to *Very low*. The line underneath shows the video
size, frame rate and an upper estimate of the file size.

### Tuning

Open **Tuning** if the detection doesn't suit your music:

- **Sensitivity**: higher finds quieter notes, but adds more false ones.
- **Max notes at once**: the most notes shown at the same time.
- **Release**: how quickly notes fade after they stop.
- **Minimum note length**: hides sounds shorter than this. The default of 40 ms
  removes flicker; above about 60 ms, fast passages start to disappear.
- **Noise gate**: ignores sounds quieter than this.
- **Tuning (A4)**: for music that isn't tuned to A = 440 Hz.

Settings are saved in your browser and restored next time.

### Keyboard shortcuts

| Key | Action |
|---|---|
| <kbd>H</kbd> | Hide or show the menu |
| <kbd>F</kbd> | Fullscreen |
| <kbd>M</kbd> | Switch between Notes and Spectrum |
| <kbd>V</kbd> | Next view (Rings, Heatmap, Grid) |
| <kbd>C</kbd> | Next colour scheme (<kbd>Shift</kbd>+<kbd>C</kbd>: previous) |
| <kbd>G</kbd> | Smooth on or off |
| <kbd>S</kbd> | Spiral line on or off |
| <kbd>R</kbd> | Reverse |
| <kbd>D</kbd> | Disco |

## How the note detection works

The detection runs entirely in the browser, on every animation frame:

1. **Constant-Q transform.** The audio is measured at each of the 84 key
   frequencies. Low notes use longer analysis windows, so neighbouring
   semitones can be told apart.
2. **Noise floor.** The level of background noise is estimated across the
   spectrum, and only what rises above it counts.
3. **Harmonic matching.** For each candidate note, the strength of its whole
   series of overtones is scored. This identifies the fundamental rather than
   an overtone, for any instrument's timbre.
4. **Harmonic subtraction.** The strongest note is accepted, its overtones are
   removed from the spectrum, and the process repeats to find the other notes
   of a chord.
5. **Smoothing.** Notes fade in and out, short blips are filtered out, and the
   level adapts to the loudness of the music.

On a test set of MIDI pieces rendered with eight instruments (piano, guitar,
violin, strings, trumpet, sax, flute and synth), this scores a frame-level F1
of about 0.74. Picking the strongest frequencies without this processing scores
about 0.51.

## Files

| Path | Contents |
|---|---|
| `web/index.html` | The visualiser: interface, drawing, audio sources and recording |
| `web/note-engine.js` | Note detection (also runs in Node, for testing) |
| `web/colour.js` | Colour maths in the OKLab colour space, so every colour looks equally bright and fades evenly |
| `web/tools/` | Evaluation scripts: `make_testset.py` renders MIDI files into a test set with ground truth, and `eval.js` and `eval_gate.js` score the detector on it |
| `spiral.py`, `utils.py` | The original Manim version, which renders a video from a MIDI or audio file |

### The original Manim version

`spiral.py` needs Python with `manim`, `librosa`, `soundfile`, `scipy`,
`colour` and (for MIDI) `pretty_midi`. Set the MIDI or audio file at the top of the script, then render it:

```
manim -pqh spiral.py Spiral
```

To render MIDI with sound you also need [FluidSynth](https://www.fluidsynth.org/)
on your PATH and a SoundFont (`.sf2`). MIDI, audio and
SoundFont files are not included in the repository.
