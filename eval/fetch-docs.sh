#!/usr/bin/env bash
# Downloads the public documents the evaluation asks about into eval/docs/ (git-ignored: their
# licences vary, so they aren't committed). Run from the repo root: bash eval/fetch-docs.sh
set -euo pipefail
mkdir -p eval/docs
fetch() { curl -fsSL --retry 2 -A "Mozilla/5.0 (cited-eval)" -o "eval/docs/$1" "$2" && echo "eval/docs/$1"; }

# A real homeowners policy form (Safeco HOM-7030), filed with the Oklahoma Insurance Department.
fetch "Safeco homeowners policy.pdf" \
  "https://www.oid.ok.gov/wp-content/uploads/2019/08/Safeco_HOM7030HO.pdf"
# Illustrative IFRS for SMEs annual report by RSM: financial statements, notes, many tables.
fetch "RSM IFRS for SMEs annual report 2024.pdf" \
  "https://rsm.global/sites/default/files/media/PDF/RSM%20IFRS%20for%20SME%20Limited%20-%20Annual%20Report%20-%2031122024.pdf"
