'use strict';

const fs = require('fs');
const path = require('path');

function readKeyMetadata(filename) {
  const filePath = path.join(__dirname, '..', 'fixtures', filename);
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function listenPort() {
  const port = Number(process.env.PORT || 7070);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Invalid PORT: ${process.env.PORT}`);
  }
  return port;
}

module.exports = { readKeyMetadata, listenPort };
