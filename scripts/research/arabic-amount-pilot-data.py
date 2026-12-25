#!/usr/bin/env python3
"""Bounded synthetic-only pilot. Freeze all splits before training; seal holdout.

No final evaluator exists here. Training/inference will receive train/val only.
Font bytes/licences are verified against pinned official Google Fonts assets.
"""
import argparse
import gzip
import hashlib
import io
import json
import random
import re
import tarfile
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, features
from fontTools.ttLib import TTFont

ALPHABET = "٠١٢٣٤٥٦٧٨٩0123456789٬٫., "
D = "[0-9٠-٩]"
AMOUNT = re.compile(rf"(?:{D}{{1,7}}|{D}{{1,3}}(?:[,٬ ]{D}{{3}}){{1,2}})[.٫]{D}{{2}}\Z")
TARGETS = ("٢٤٫٧٥", "١٬٢٣٤٫٥٠")
VALID = ("indic", "western", "mixed", "space")
INVALID = ("malformed", "reference", "blank", "occluded")
TO_INDIC = str.maketrans("0123456789.,", "٠١٢٣٤٥٦٧٨٩٫٬")
SPEC = json.loads(Path(__file__).with_name("amount-pilot-fonts.json").read_text())
SEEDS = {"train": 90261741, "val": 380251607, "holdout": 713902416}
# All disjoint receipt layouts, field positions and detector jitter ranges.
# (parent width, height, field x, field y, field width, field height, label mode)
LAYOUTS = {
    "train": [(512, 176, 140, 43, 326, 69, 0), (500, 180, 44, 58, 360, 75, 1),
              (540, 182, 175, 38, 323, 80, 2), (490, 170, 102, 66, 350, 67, 3)],
    "val": [(524, 196, 146, 74, 325, 70, 4), (492, 188, 25, 45, 378, 76, 5),
            (558, 174, 188, 51, 327, 72, 6)],
    "holdout": [(570, 208, 192, 89, 336, 74, 7), (508, 192, 63, 29, 367, 81, 8),
                (536, 202, 115, 100, 382, 65, 9)],
}
COUNTS = {"train": (160, 60), "val": (20, 20), "holdout": (24, 24)}

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")

def fetch(path, url, expected, download):
    if not path.exists():
        if not download:
            raise RuntimeError(f"Missing pinned local source: {path.name}")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(urllib.request.urlopen(url, timeout=90).read())
    if sha(path) != expected:
        raise RuntimeError(f"Asset SHA mismatch: {path.name}")

def assets(root, download=False):
    if not features.check("raqm"):
        raise RuntimeError("Pillow RAQM unavailable")
    evidence = {}
    for key, (font_path, font_hash, license_hash) in SPEC["fonts"].items():
        base = "https://raw.githubusercontent.com/google/fonts/" + SPEC["revision"] + "/ofl/"
        face = root / "fonts" / (key + ".ttf")
        lic = root / "fonts" / (key + ".OFL.txt")
        fetch(face, base + urllib.parse.quote(font_path), font_hash, download)
        fetch(lic, base + font_path.split("/")[0] + "/OFL.txt", license_hash, download)
        text = lic.read_text(encoding="utf-8")
        assert "SIL OPEN FONT LICENSE" in text.upper() and "1.1" in text, key
        cmap = TTFont(face).getBestCmap()
        missing = [f"U+{ord(c):04X}" for c in ALPHABET if ord(c) not in cmap]
        assert not missing, (key, missing)
        evidence[key] = {"source": base + urllib.parse.quote(font_path),
                         "license_source": base + font_path.split("/")[0] + "/OFL.txt",
                         "font_sha256": font_hash, "license_sha256": license_hash,
                         "license": "OFL-1.1", "missing": missing}
    return evidence

def token(r, kind, split, j):
    # Adjacent pairs share all digits except one easily confused final glyph.
    # Pair RNG is separate from the image RNG; no token/length passed to inference.
    pair = j // 2
    n = r.randint(1000, 987654) if pair % 2 else r.randint(1, 999)
    frac = r.randrange(100)
    alternatives = ((0, 5), (1, 7), (2, 3), (6, 9), (4, 8))
    a, b = alternatives[pair % len(alternatives)]
    frac = (frac // 10) * 10 + (a if j % 2 == 0 else b)
    western = f"{n:,}.{frac:02d}" if pair % 2 else f"{n}.{frac:02d}"
    if kind == "indic":
        if split != "train" and j < (6 if split == "val" else 8):
            return TARGETS[j % 2]
        out = western.translate(TO_INDIC)
    elif kind == "western":
        out = western
    elif kind == "mixed":
        out = "".join(c.translate(TO_INDIC) if i % 2 == pair % 2 else c for i, c in enumerate(western))
    elif kind == "space":
        out = f"{max(1000,n):,}.{frac:02d}".replace(",", " ")
        if pair % 2:
            out = out.translate(TO_INDIC)
    elif kind == "malformed":
        out = r.choice([western.replace(".", ".."), western[:-1], western + "X",
                        f"{n},2.{frac:02d}", f"{n}.O{frac%10}",
                        western.translate(TO_INDIC).replace("٫", "٬٫")])
    elif kind == "reference":
        out = r.choice(["REF " + western, "INV-" + western.translate(TO_INDIC),
                        "رقم " + western.translate(TO_INDIC), "2027/01/" + f"{pair%28+1:02d}",
                        "TX-" + str(n), "VAT " + western])
    elif kind == "blank":
        out = r.choice(["", "", "", "—", "••", "____", "لا يوجد"])
    else:
        out = western.translate(TO_INDIC) if pair % 2 else western
    # Prevent the two diagnostic strings from ever being direct training targets.
    if split == "train" and out in TARGETS:
        out = out[:-1] + "٩"
    return out

def draw_numeric(draw, xy, label, font, color):
    """Print an isolated left-to-right numeric field, exact code-point order.

    Render each digit/punctuation with its own advance; never let Unicode
    bidi reorder mixed-script numeric groups. No effect at inference.
    """
    x, y = xy
    for char in label:
        draw.text((x, y), char, font=font, fill=color, anchor="ls", direction="ltr")
        x += draw.textlength(char, font=font, direction="ltr")

def render(path, printed, face, layout, r, level, category):
    width, height, x, y, fw, fh, mode = layout
    base = r.randrange(225, 256)
    canvas = Image.new("L", (width, height), base)
    d = ImageDraw.Draw(canvas)
    ink = r.randrange(8, 72)
    small = ImageFont.truetype(str(face), r.choice([17, 19, 21]))
    # Original fake document context and independent layout families.
    d.text((9, 8), ("TEST ONLY", "DUMMY BILL", "فاتورة وهمية", "SAMPLE RECEIPT")[mode % 4],
           font=small, fill=ink, direction="ltr")
    if mode % 3 == 0:
        d.rectangle((x-5, y-5, x+fw+5, y+fh+5), outline=base-42, width=1)
        d.text((max(4, x-100), y+12), "TOTAL", font=small, fill=ink)
    elif mode % 3 == 1:
        d.line((8, y-4, width-8, y-4), fill=base-50, width=1)
        d.text((x+fw+10, y+10), "SAR", font=small, fill=ink)
    else:
        d.line((x-7, y-12, x-7, y+fh+10), fill=base-48, width=1)
        d.text((max(4, x-90), y+fh+5), "المجموع", font=small, fill=ink, direction="rtl")
    if mode % 2 == 0:
        d.line((8, y+fh+12, width-8, y+fh+12), fill=base-30, width=1)
    else:
        d.text((10, height-25), "NO TRANSACTION", font=small, fill=base-92)
    size = r.randint(32, 48)
    is_numeric = all(c in ALPHABET for c in printed)
    font = ImageFont.truetype(str(face), size)
    def length(f):
        return sum(d.textlength(c, font=f, direction="ltr") for c in printed) if is_numeric else d.textlength(printed, font=f, direction="ltr")
    while length(font) > fw-55 and size > 20:
        size -= 2
        font = ImageFont.truetype(str(face), size)
    # The detector region is fixed by layout, NOT derived from a labelled
    # word box. Margin/offset/scale vary; neighboring rules may enter crop.
    pos_x = x + r.randint(17, 29)
    baseline = y + int(fh*.72) + r.randint(-3, 3)
    if is_numeric:
        draw_numeric(d, (pos_x, baseline), printed, font, ink)
    else:
        d.text((pos_x, baseline), printed, font=font, fill=ink, anchor="ls", direction="ltr")
    if category == "occluded":
        # Mask a random plausible stripe through the field or clip its left/right.
        if r.random() < .5:
            a = pos_x + r.randrange(1, 28)
            d.rectangle((a, baseline-size, a+r.randrange(18, 35), baseline+6), fill=base)
        else:
            a = pos_x + r.randrange(15, 53)
            d.rectangle((a, y, a+r.randrange(32, 61), y+fh), fill=base-7)
    dx = r.uniform(-2, 2) * level
    tilt = r.uniform(-.008,.008) * (level+1)
    coeff = (1+r.uniform(-.008,.008)*level, tilt, dx, -tilt/2,
             1+r.uniform(-.008,.008)*level, r.uniform(-1.5,1.5)*level,
             r.uniform(-.000045,.000045)*level, r.uniform(-.00005,.00005)*level)
    canvas = canvas.transform(canvas.size, Image.Transform.PERSPECTIVE, coeff, Image.Resampling.BICUBIC, fillcolor=base)
    arr = np.asarray(canvas, dtype=np.float32)
    yy, xx = np.mgrid[:height, :width]
    shadow = (level*.04)*np.exp(-((xx-r.uniform(0,width))**2+(yy-r.uniform(0,height))**2)/(2*75**2))
    noise = np.random.default_rng(r.getrandbits(32)).normal(0,[.4,1.5,3.5,5.8][level],arr.shape)
    arr = arr*(1-shadow-level*.022*xx/width)+noise
    canvas = Image.fromarray(np.clip(arr,0,255).astype(np.uint8))
    if level:
        canvas = canvas.filter(ImageFilter.GaussianBlur([0,.35,.7,1.1][level]))
    if level >= 2:
        scale = [1,1,.81,.66][level]
        canvas = canvas.resize((round(width*scale), round(height*scale)), Image.Resampling.BILINEAR).resize((width,height), Image.Resampling.BICUBIC)
    buf = io.BytesIO()
    canvas.save(buf, "JPEG", quality=[96,85,69,48][level])
    # Nonideal detector crop: independent translations and asymmetric margins.
    jitter = [3,5,7,10][level]
    left = x+r.randint(-jitter-5,jitter)
    top = y+r.randint(-jitter-4,jitter)
    right = x+fw+r.randint(-jitter,jitter+5)
    bottom = y+fh+r.randint(-jitter,jitter+4)
    if category == "occluded" and r.random()<.25:
        left = pos_x+r.randint(9,18)
    crop = Image.open(io.BytesIO(buf.getvalue())).crop((left,top,right,bottom))
    crop.save(path,"PNG",compress_level=6)
    return [left,top,right,bottom]

def generate(root, output, split):
    output.mkdir(parents=True, exist_ok=False)
    r = random.Random(SEEDS[split])
    rows = []
    for font in sorted(k for k in SPEC["fonts"] if k.startswith(split+"-")):
        for category in VALID + INVALID:
            count = COUNTS[split][category in INVALID]
            for j in range(count):
                pair_seed = r.getrandbits(64) if j%2==0 else pair_seed
                tr = random.Random(pair_seed)
                printed = token(tr,category,split,j)
                expected = printed if category in VALID else None
                if expected is not None:
                    assert AMOUNT.fullmatch(expected), (category, expected)
                level = j % 4
                layout = LAYOUTS[split][r.randrange(len(LAYOUTS[split]))]
                name = hashlib.sha256(str(r.getrandbits(128)).encode()).hexdigest()[:24]+".png"
                coords=render(output/name,printed,root/"fonts"/(font+".ttf"),layout,r,level,category)
                rows.append({"image":name,"sha256":sha(output/name),"printed":printed,"expected":expected,
                             "group":category,"font":font,"layout":layout[-1],"level":level,
                             "detector_crop":coords,"pair":str(pair_seed)})
    rows.sort(key=lambda row:row["image"])
    manifest=output/"manifest.json"
    write_json(manifest,rows)
    return rows,sha(manifest)

def pack_sealed(directory, output):
    # Fixed tar metadata and gzip mtime: independent of clock and path.
    with output.open("wb") as raw, gzip.GzipFile(filename="",mode="wb",fileobj=raw,mtime=0,compresslevel=6) as gz:
        with tarfile.open(fileobj=gz,mode="w") as tar:
            for p in sorted(directory.iterdir()):
                info=tarfile.TarInfo(p.name)
                info.size=p.stat().st_size; info.mtime=0; info.mode=0o444
                with p.open("rb") as stream:
                    tar.addfile(info,stream)

def freeze(root):
    assert not (root/"freeze-seal.json").exists(), "Refusing to regenerate a frozen pilot"
    evidence=assets(root)
    (root/"data").mkdir(exist_ok=False)
    result={}; seen=set()
    for split in ["train","val","holdout"]:
        if split=="holdout":
            # Generate, hash and seal; do not leave a readable final dataset in
            # the trainer's data path. No scoring/prediction here or later.
            with tempfile.TemporaryDirectory(dir=root) as tmp:
                dest=Path(tmp)/"holdout"
                rows,manifest=generate(root,dest,split)
                archive=root/"sealed-final-holdout.tar.gz"
                pack_sealed(dest,archive)
                archive.chmod(0o444)
                result[split]={"archive_sha256":sha(archive),"manifest_sha256":manifest,"samples":len(rows),
                               "sealed":True,"evaluated":False}
        else:
            rows,manifest=generate(root,root/"data"/split,split)
            result[split]={"manifest_sha256":manifest,"samples":len(rows)}
        digests={v["sha256"] for v in rows}
        assert len(digests)==len(rows) and not seen&digests, (split,"duplicate images")
        seen|=digests
        if split!="holdout":
            chars=set("".join(v["expected"] or "" for v in rows))
            assert set(ALPHABET)<=chars,(split,set(ALPHABET)-chars)
        print("FROZEN",split,result[split],flush=True)
    for split, info in result.items():
        info["seed"]=SEEDS[split]
        info["fonts"]=sorted(k for k in SPEC["fonts"] if k.startswith(split+"-"))
        info["layouts"]=[row[-1] for row in LAYOUTS[split]]
    write_json(root/"freeze-seal.json",{"splits":result,"font_preflight":evidence,
        "alphabet":[{"char":ch,"unicode":f"U+{ord(ch):04X}","ctc_index":i+1} for i,ch in enumerate(ALPHABET)],
        "reject":"binary reject/nonamount head; CTC blank index 0", "no_shared_image_sha256":True,
        "generator_environment":{"pillow":Image.__version__,"numpy":np.__version__,
                                 "raqm":features.version("raqm"),"freetype":features.version("freetype2"),
                                 "jpeg":features.version("libjpeg_turbo")},
    })

if __name__=="__main__":
    ap=argparse.ArgumentParser()
    ap.add_argument("stage",choices=["acquire","freeze"])
    ap.add_argument("root",type=Path)
    args=ap.parse_args()
    args.root.mkdir(parents=True,exist_ok=True)
    if args.stage=="acquire":
        assets(args.root,True)
    else:
        freeze(args.root)
