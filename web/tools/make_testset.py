# Render MIDI pieces with different GM instruments + write frame-level ground truth.
import sys, os, json, subprocess, numpy as np, pretty_midi, warnings
warnings.filterwarnings("ignore")
proj, out = sys.argv[1], sys.argv[2]
SF2 = os.path.join(proj, "GeneralUser-GS.sf2")
SR, DUR, FPS = 48000, 30.0, 30
pieces = {"furelise": "FurElise.mid", "anotherlove": "Another_Love.mid", "maple": "Maple-Leaf-Rag.mid",
          "bumblebee": "Bumblebee.mid"}
programs = {"piano": 0, "guitar": 24, "violin": 40, "strings": 48, "trumpet": 56, "sax": 65, "flute": 73, "synthlead": 81}
cases = [("furelise", p) for p in programs] + [("anotherlove", "piano"), ("anotherlove", "strings"), ("maple", "piano"), ("maple", "guitar"),
                                            ("bumblebee", "piano"), ("bumblebee", "violin")]
manifest = []
for piece, prog in cases:
    pm = pretty_midi.PrettyMIDI(os.path.join(proj, pieces[piece]))
    if piece == "furelise":                      # file has duplicated tracks
        pm.instruments = pm.instruments[:2]
    for inst in pm.instruments:
        inst.program = programs[prog]
        inst.notes = [n for n in inst.notes if n.start < DUR]
        for n in inst.notes: n.end = min(n.end, DUR)
    name = f"{piece}_{prog}"
    mid = os.path.join(out, name + ".mid"); wav = os.path.join(out, name + ".wav")
    pm.write(mid)
    subprocess.run(["fluidsynth", "-ni", "-g", "0.6", "-r", str(SR), "-F", wav, SF2, mid], check=True, capture_output=True)
    roll = pm.get_piano_roll(fs=FPS)[21:105, : int(DUR * FPS)]   # 84 x frames
    np.save(os.path.join(out, name + "_gt.npy"), (roll.T > 0).astype(np.uint8))
    manifest.append(name)
    print(name)
json.dump(manifest, open(os.path.join(out, "manifest.json"), "w"))
