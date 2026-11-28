#!/usr/bin/env node
// Stands in for the user's installed `claude` CLI: `claude auth status --json`.
if (process.argv[2] === 'auth' && process.argv[3] === 'status')
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' }));
else process.exit(1);
