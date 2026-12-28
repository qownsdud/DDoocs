"""Generate a clean 512x512 rounded-square app icon for DDoocs Studio."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent / "assets" / "icon.png"
OUT.parent.mkdir(parents=True, exist_ok=True)

SIZE = 1024  # Draw at 2x for crisp antialiasing
img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)

# Rounded square gradient background (blue-600 -> indigo-600)
pad = 64
radius = 210
mask = Image.new("L", (SIZE, SIZE), 0)
ImageDraw.Draw(mask).rounded_rectangle((pad, pad, SIZE - pad, SIZE - pad), radius=radius, fill=255)

bg = Image.new("RGBA", (SIZE, SIZE))
bg_draw = ImageDraw.Draw(bg)
for y in range(SIZE):
    t = y / (SIZE - 1)
    r = int(37 * (1 - t) + 67 * t)
    g = int(99 * (1 - t) + 56 * t)
    b = int(235 * (1 - t) + 202 * t)
    bg_draw.line([(0, y), (SIZE, y)], fill=(r, g, b, 255))

img.paste(bg, (0, 0), mask)

# Crisp white folded document sheet
dx0, dy0, dx1, dy1 = 272, 200, 752, 824
fold = 128
sheet = [(dx0, dy0), (dx1 - fold, dy0), (dx1, dy0 + fold), (dx1, dy1), (dx0, dy1)]
draw.polygon(sheet, fill=(255, 255, 255, 255))
# Subtle rounded corners feel via folded flap shadow
draw.polygon([(dx1 - fold, dy0), (dx1 - fold, dy0 + fold), (dx1, dy0 + fold)], fill=(219, 234, 254, 255))

# Minimal text lines on the sheet (representing universal document formats)
line_color = (59, 130, 246, 255)
muted_color = (148, 163, 184, 255)
draw.rounded_rectangle((352, 392, 592, 434), radius=21, fill=line_color)
draw.rounded_rectangle((352, 488, 672, 522), radius=17, fill=muted_color)
draw.rounded_rectangle((352, 566, 672, 600), radius=17, fill=muted_color)
draw.rounded_rectangle((352, 644, 540, 678), radius=17, fill=muted_color)

# Downsample to 512x512
final = img.resize((512, 512), Image.Resampling.LANCZOS)
final.save(OUT, format="PNG")
print(f"Generated {OUT} ({OUT.stat().st_size} bytes)")
