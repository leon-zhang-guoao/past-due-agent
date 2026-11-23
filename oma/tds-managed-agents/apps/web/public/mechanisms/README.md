# OMA core mechanism animations

The ten standalone HTML files in `en/` and `zh/` are the interactive models linked from `/showcases/mechanisms/`. Each embeds its SVG, CSS, and JavaScript and can also be opened directly without a server.

To regenerate them locally, install the Anatomy skill, then run:

```bash
node apps/web/scripts/build-mechanisms.mjs
```

The generator reads `~/.codex/skills/anatomy` by default. Set `ANATOMY_SKILL_DIR` if it is installed elsewhere. The public site build only copies the generated HTML and does not need the skill.

The OMA Showcases index treats these as interactive concept explainers below the two complete scenarios. English and Chinese gallery routes are `/showcases/mechanisms/` and `/showcases/mechanisms/zh/`.

Each page has a parts inventory. Clicking a labeled functional part in the SVG or its inventory card pauses the tour, highlights that part, and explains its role. Use the step buttons, timeline, or keyboard arrows to change stages; clicking empty drawing space does not advance the tour.

Every case page includes top and bottom links back to the corresponding language gallery. The standalone package generator sets those links to its local `index.html` instead.
