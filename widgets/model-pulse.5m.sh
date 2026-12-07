#!/bin/bash
# <xbar.title>Model Pulse</xbar.title>
# <xbar.version>v0.1</xbar.version>
# <xbar.desc>Zero-jargon AI model vibe check in your macOS menu bar</xbar.desc>
#
# Drop or symlink this file into your SwiftBar / xbar plugins folder.
# Once modelpulse.automadic.ai is live, set MODEL_PULSE_URL below to hit the hosted API.

export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export MODEL_PULSE_URL="${MODEL_PULSE_URL:-https://modelpulse.automadic.ai/api/pulse}"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

exec bun "$REPO_DIR/bin/model-pulse.ts" --bar
