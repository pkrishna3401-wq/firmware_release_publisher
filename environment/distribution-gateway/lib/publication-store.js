'use strict';

const fs = require('fs');
const path = require('path');

class PublicationLedger {
  constructor(ledgerFile) {
    this.ledgerFile =
      ledgerFile || path.join(__dirname, '..', 'data', 'gateway.json');
    this.data = this._load();
  }

  _load() {
    if (fs.existsSync(this.ledgerFile)) {
      return JSON.parse(fs.readFileSync(this.ledgerFile, 'utf8'));
    }
    return { publications: [], byToken: {} };
  }

  _save() {
    fs.mkdirSync(path.dirname(this.ledgerFile), { recursive: true });
    fs.writeFileSync(this.ledgerFile, `${JSON.stringify(this.data, null, 2)}\n`);
  }

  lookupByToken(requestToken) {
    const publicationId = this.data.byToken[requestToken];
    if (!publicationId) {
      return null;
    }
    const stored = this.data.publications.find(
      (entry) => entry.publication_id === publicationId
    );
    if (!stored) {
      return null;
    }
    return {
      publication_id: stored.publication_id,
      request_token: stored.request_token,
      status: stored.status,
    };
  }

  commit(requestToken, descriptor) {
    const replay = this.lookupByToken(requestToken);
    if (replay) {
      return {
        publication_id: replay.publication_id,
        request_token: replay.request_token,
        status: replay.status,
      };
    }

    const bundleSuffix = requestToken.startsWith('token-')
      ? requestToken.slice('token-'.length)
      : requestToken;
    const publicationId = `pub-${bundleSuffix}`;
    const receipt = {
      publication_id: publicationId,
      request_token: requestToken,
      status: 'PUBLISHED',
      descriptor,
    };

    this.data.publications.push(receipt);
    this.data.byToken[requestToken] = publicationId;
    this._save();

    return {
      publication_id: receipt.publication_id,
      request_token: receipt.request_token,
      status: receipt.status,
    };
  }

  size() {
    return this.data.publications.length;
  }
}

module.exports = { PublicationLedger };
