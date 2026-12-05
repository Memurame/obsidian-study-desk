#!/bin/sh
# Kopiert das gebaute Plugin in einen Obsidian-Vault.
# Nutzung: ./install.sh [Pfad-zum-Vault]   (Standard: $OBSIDIAN_VAULT)
set -e
VAULT="${1:-$OBSIDIAN_VAULT}"
if [ -z "$VAULT" ]; then
  echo "Bitte Vault-Pfad angeben: ./install.sh ~/Pfad/zum/Vault  (oder OBSIDIAN_VAULT setzen)" >&2
  exit 1
fi
DEST="$VAULT/.obsidian/plugins/study-desk-claude"
mkdir -p "$DEST"
cp main.js manifest.json styles.css "$DEST/"
echo "Installiert nach $DEST – in Obsidian Strg+R drücken."
