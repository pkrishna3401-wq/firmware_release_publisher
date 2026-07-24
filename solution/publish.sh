#!/bin/bash
# Install the reference solution into the target directory /app/publisher
mkdir -p /app/publisher
cp -r /app/solution/publisher/* /app/publisher/
echo "Reference solution installed successfully."
exit 0
