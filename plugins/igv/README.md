# IGV Genome Browser

Agent-controllable [IGV.js](https://github.com/igvteam/igv.js) side pane for Pi Roam.

## Tools
- `igv_open` — initialize genome (`hg19`, `hg38`, `mm39`, etc.), locus, or built-in public demo preset (`preset: "1000g-tp53"` loads real 1000 Genomes HG00096 exome BAM + chr17 VCF at TP53).
- `igv_goto` — jump/zoom live to any gene or genomic coordinates.
- `igv_load_track` — load any public HTTPS or local CAS-backed BAM, CRAM, VCF, BED, or BigWig track.
- `igv_remove_track` / `igv_clear_tracks` — manage tracks.
- `igv_state` — read current genome, locus, and tracks.
