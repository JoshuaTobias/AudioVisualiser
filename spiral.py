from manim import *
from colour import Color
import numpy as np
from utils import (
    piano_label, compute_key_magnitudes, trim_audio,
    compute_midi_magnitudes, midi_to_audio,
)

# ---------------------------------------------------------------------------
# Source selection — flip USE_MIDI to switch between audio and MIDI modes
# ---------------------------------------------------------------------------
USE_MIDI      = True
MIDI_PATH     = "Another_Love.mid"
SOUNDFONT     = "GeneralUser-GS.sf2"          # path to a .sf2 soundfont, or None to skip audio
AUDIO_PATH    = "furElise.mp3"
TEST_DURATION = None          # seconds; set to None for the full piece


class Spiral(Scene):
    def construct(self):
        self.camera.background_color = WHITE
        num_loops = 7
        segments_per_loop = 12
        n_pts = 50

        def spiral_pt(t):
            return np.array([(t / TAU) * np.cos(t), (t / TAU) * np.sin(t), 0])

        fills = VGroup()
        outlines = VGroup()
        labels = VGroup()

        for loop in range(num_loops):
            for seg in range(segments_per_loop):
                t_start = (loop + seg / segments_per_loop) * TAU
                t_end   = (loop + (seg + 1) / segments_per_loop) * TAU
                t_mid   = (t_start + t_end) / 2

                inner_pts = [spiral_pt(t) for t in np.linspace(t_start, t_end, n_pts)]
                outer_pts = [spiral_pt(t) for t in np.linspace(t_end + TAU, t_start + TAU, n_pts)]

                hue = seg / segments_per_loop
                c = Color(hue=hue, saturation=1.0, luminance=0.5)
                shape = Polygon(*inner_pts, *outer_pts)
                shape.set_fill(ManimColor.from_hex(c.hex_l), opacity=0)
                shape.set_stroke(width=0)
                fills.add(shape)

                note_index = loop * segments_per_loop + seg
                r_center = t_mid / TAU + 0.5
                center = np.array([r_center * np.cos(t_mid), r_center * np.sin(t_mid), 0])
                angle = t_mid % TAU
                rotation = t_mid + (PI if angle > PI else 0)
                label = Text(piano_label(note_index), font_size=10, color=BLACK)
                label.move_to(center)
                label.rotate(rotation)
                labels.add(label)

        for loop in range(num_loops):
            for seg in range(segments_per_loop):
                t_start = (loop + seg / segments_per_loop) * TAU
                t_end   = (loop + (seg + 1) / segments_per_loop) * TAU
                arc = ParametricFunction(
                    lambda t: np.array([(t / TAU) * np.cos(t), (t / TAU) * np.sin(t), 0]),
                    t_range=[t_start, t_end],
                    stroke_width=2,
                    color=BLACK,
                )
                outlines.add(arc)

        scene_group = VGroup(fills, outlines, labels)
        scene_group.move_to(ORIGIN)
        scene_group.rotate(270 * DEGREES)
        scene_group.scale_to_fit_height(config.frame_height * 0.9)

        # ------------------------------------------------------------------
        # Compute per-frame magnitudes and prepare audio
        # ------------------------------------------------------------------
        if USE_MIDI:
            print("Parsing MIDI...")
            magnitudes, duration = compute_midi_magnitudes(MIDI_PATH, fps=config.frame_rate)
            print(f"MIDI duration: {duration:.2f}s  |  Frames: {len(magnitudes)}")

            render_duration = min(duration, TEST_DURATION) if TEST_DURATION else duration
            render_frames = int(render_duration * config.frame_rate)
            magnitudes = magnitudes[:render_frames]

            # Render MIDI to audio if a soundfont is provided
            if SOUNDFONT:
                rendered_wav = "midi_rendered.wav"
                print("Rendering MIDI audio via FluidSynth...")
                if midi_to_audio(MIDI_PATH, rendered_wav, SOUNDFONT):
                    trim_audio(rendered_wav, render_duration, "midi_trimmed.wav")
                    self.add_sound("midi_trimmed.wav")
                    print("Audio added.")
            else:
                print("No soundfont supplied — set SOUNDFONT to a .sf2 path for audio.")
        else:
            print("Analysing audio...")
            magnitudes = compute_key_magnitudes(
                AUDIO_PATH, fps=config.frame_rate, threshold=0.50, window_seconds=0.25
            )
            duration = len(magnitudes) / config.frame_rate
            print(f"Audio duration: {duration:.2f}s  |  Frames: {len(magnitudes)}")

            render_duration = min(duration, TEST_DURATION) if TEST_DURATION else duration
            trimmed_audio = "audio_trimmed.wav"
            trim_audio(AUDIO_PATH, render_duration, trimmed_audio)
            self.add_sound(trimmed_audio)

        # ------------------------------------------------------------------
        # Animate
        # ------------------------------------------------------------------
        self.add(scene_group)

        elapsed = [0.0]

        def update_opacities(mob, dt):
            elapsed[0] += dt
            frame = min(int(elapsed[0] * config.frame_rate), len(magnitudes) - 1)
            for i, shape in enumerate(fills):
                shape.set_fill(opacity=float(magnitudes[frame, i]))

        fills.add_updater(update_opacities)
        self.wait(render_duration)
        fills.remove_updater(update_opacities)
