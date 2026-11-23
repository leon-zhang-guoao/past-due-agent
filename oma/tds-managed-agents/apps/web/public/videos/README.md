# Showcase video asset

Place the OMA introduction video at:

```text
apps/web/public/videos/oma-introduction.mp4
```

The Astro build copies this file to `dist/videos/oma-introduction.mp4`.
Main Node serves it at:

```text
/showcase/videos/oma-introduction.mp4
```

The video page renders the player even when the MP4 has not been added yet;
the browser will show its native missing-media state until the asset is
present.

The Open Atlas introduction uses the same directory and is served at:

```text
apps/web/public/videos/open-atlas-intro.mp4
/showcase/videos/open-atlas-intro.mp4
```

Poster source images are kept beside the videos, with SVG overlays providing
the exact product text:

```text
oma-introduction-poster.png
open-atlas-intro-poster.png
oma-introduction-poster.svg
open-atlas-intro-poster.svg
```
