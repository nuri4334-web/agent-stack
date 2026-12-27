"""Draws the app icon (a shield with a check mark, in the app's green) into ../assets. Needs Pillow."""
from pathlib import Path

from PIL import Image, ImageDraw

FOREST, LIME = (22, 51, 0, 255), (159, 232, 112, 255)
ASSETS = Path(__file__).resolve().parents[1] / "assets"
SIZE = 1024


def curve(start, control, end, steps=40):
    return [
        tuple((1 - t) ** 2 * s + 2 * (1 - t) * t * c + t ** 2 * e for s, c, e in zip(start, control, end))
        for t in (i / steps for i in range(steps + 1))
    ]


image = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
draw = ImageDraw.Draw(image)
shield = (
    [(512, 40), (940, 190)]
    + curve((940, 190), (950, 780), (512, 990))
    + curve((512, 990), (74, 780), (84, 190))
)
draw.polygon(shield, fill=FOREST)
check = [(300, 500), (450, 655), (735, 345)]
draw.line(check, fill=LIME, width=112, joint="curve")
for x, y in (check[0], check[-1]):
    draw.ellipse((x - 56, y - 56, x + 56, y + 56), fill=LIME)

ASSETS.mkdir(exist_ok=True)
image.resize((256, 256), Image.LANCZOS).save(ASSETS / "icon.png")
image.resize((32, 32), Image.LANCZOS).save(ASSETS / "tray.png")
image.save(ASSETS / "icon.ico", sizes=[(s, s) for s in (16, 20, 24, 32, 40, 48, 64, 128, 256)])
