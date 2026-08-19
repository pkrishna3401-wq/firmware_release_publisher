#!/bin/bash
# Install the reference solution into the target directory /app/publisher
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p /app/publisher
cp -r "$SCRIPT_DIR/publisher/"* /app/publisher/
echo "Reference solution installed successfully."
exit 0
