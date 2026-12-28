.PHONY: check readme

check:
	pi-roam plugin check .

readme:
	quarto render README.qmd --to gfm
	@sed -i '1,/^# Tastefull$$/{ /^# Tastefull$$/!d }' README.md
