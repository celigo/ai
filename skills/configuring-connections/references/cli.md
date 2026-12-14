# Configuring Connections with the `celigo` CLI

The commands for each section of the configuring-connections skill. Section and step names match [SKILL.md](../SKILL.md). Before the first write of a session (create, update, set, delete, enable-debug, authorize, register), confirm which account the CLI targets with one `celigo profile whoami` (the account, environment and token it authenticates as) -- see getting-started, "Which account the CLI targets".

## Writes: `set` and `update`

For most resource types, `celigo <type> set` does the GET, edit, and PUT for you. Connections and iClients are the exception, because their GET masks credentials: `set` applies only the PATCH-whitelisted fields, as one atomic PATCH that never re-sends the masks, and refuses any other field rather than fall back to a GET and PUT on its own; any other field takes `update`, with the real secrets in place of the masks.

- **`connections set`** -- `name`, `aiDescription`, `debugDate`, `debugUntil`, `<adaptor>.concurrencyLevel`, `<adaptor>.targetConcurrencyLevel`, `_borrowConcurrencyFromConnectionId`, `autoRecoverRateLimitErrors`, `endUserProvidedFields`, `http.rateLimit.failStatusCode`, `http.rateLimit.failPath`, `http.rateLimit.failHeaders`, `http.rateLimit.limit`, `as2.contentBasedFlowRouter._scriptId`, `as2.contentBasedFlowRouter.function` (and the same two under `van`). `<adaptor>` is the connection's `type` block (`http.concurrencyLevel`); `field=null` removes the field.
- **`iclients set`** -- `oauth2.failPath` only.
- **`update`** sends the complete document (PUT) from stdin or `--file`. Never leave a masked `"******"` value in it, and never pass `--force` to get a mask through: if `update` refuses the body because it still holds a mask, replace every mask with the real value, and never leave a secret out (an omitted or placeholder secret clears the stored one; SKILL.md, Credential Discipline). `set` stays the path for the whitelisted fields.
- **`create`** refuses masked values with no override -- a new connection has no secret behind the mask.

**An update carries every secret in plaintext.** In a `connections update` or `iclients update`, never leave a `******` in the body or rely on it to keep the stored secret. From CLI 2026.12.3, `update` refuses a mask with no override (`--force` included) wherever the platform would save the asterisks as the secret (most of a connection's or iClient's credentials), naming each field to re-enter. Other masks are refused unless `--force`, and `set`'s help names `update --force` (re-entering each masked credential it names); older CLIs' help and refusals may still say a mask sent back keeps the stored secret and suggest `--force`. Never pass `--force` to get a mask through; re-enter every secret. Never drop a secret field instead: a connection clears an omitted secret (a static-token connection without its token is refused with 422), an `oauth2` iClient block without `clientSecret` is refused with 422 `missing_required_field`, and what another iClient provider does with an omitted secret depends on the provider ([iClient Operations](iclients.md#iclient-operations)). A full update needs the real credentials, so it is the user's to make in the Celigo UI, as is any new credential; a Google service account iClient needs its full JSON key on every update.

```bash
celigo connections set <id> name="Shopify - my-store"
celigo connections set <id> http.targetConcurrencyLevel=10   # http.concurrencyLevel once autoRecoverRateLimitErrors is false
celigo connections update <id> --file connection.json   # the complete document, every secret in plaintext, no ****** left
celigo iclients update <id> --file iclient.json   # every secret in plaintext, no ****** left
```

## 3. Check for existing connections

```bash
# Search the account for existing connections by name or keyword
celigo account search "<application-name>" [--type connection]

# Show what uses a connection (exports, imports)
celigo account dependencies connection <id>

# Find offline connections used by enabled flows, orphaned connections
celigo account lint

# Search marketplace for pre-built integration templates
celigo templates marketplace

# Preview a template's connection model
celigo templates preview <id> --model Connection

# List connections with their connector identity -- match on this, not on the name
celigo connections list --fields _id,name,type,offline,http._httpConnectorId,http._httpConnectorApiId,assistant
```

`account search`, `account dependencies`, and `account lint` read a local account index that auto-refreshes when it is older than 15 minutes (`CELIGO_INDEX_STALE_MINUTES`; `--no-refresh` skips the refresh). Force a fresh snapshot with `celigo account snapshot`. Before deleting a connection, ask the server rather than the index: `celigo connections dependencies <id>` walks every reference path, including ones the local graph can miss.

## 4. Check for a pre-built connector and global iClient

```bash
# Find the connector for an application name or a base URL, with what its form prescribes
celigo http-connectors match "<application-name-or-url>"

# Search HTTP connectors (550+ apps: Shopify, Stripe, HubSpot, etc.)
celigo http-connectors list [--search <term>]
celigo http-connectors get <id> --full    # see auth config, endpoints, resources

# Scaffold a connection from the connector's own form; --dry-run prints the body without creating it
celigo connections create --connector <id> [--api <apiId>] --name "<System> - <environment>" --dry-run

# Search trading partner connectors (EDI, AS2, VAN)
celigo tp-connectors list
```

The connector list is abridged: no base URIs or auth details. `celigo http-connectors match <url|name>` reads them for the connectors that fit and reports what each one's connection form prescribes -- the auth types it offers and the one it preselects, Celigo's global iClient when it ships one (`globalIClientId`), and the fields you must set. `get --full` includes the endpoints, resources, supported fields, and global iClient references.

`celigo connections get <id>` adds a note on stderr when a connector OAuth connection has an empty `http._iClientId`, saying whether it authorizes through the connector's global iClient or still needs an iClient of its own.

## 5. Choose the type, auth method, and build

```bash
celigo connections create < connection.json
celigo connections create --connector <id|name> --name "<name>"    # scaffold from a pre-built HTTP connector
```

`create` is connector-first. `--connector` scaffolds what the connector's own form saves -- form type, connector, API and version ids, its default auth type and pre-configured fields, a base URI -- merges your body's fields over it, and lists on stderr the fields you still have to set; it never invents credentials. A hand-written `type: "http"` body whose base URI a pre-built connector serves is refused (use `--connector`, or `--allow-raw-http` to create the raw connection deliberately), and a connector body whose `http.auth.type` the connector doesn't offer needs `--auth-type <type>` to confirm it. `--tp-connector <id|name>` links an `as2`, `ftp`, or `s3` connection to a trading partner connector -- in practice `as2` or `ftp`, since every published trading partner connector is AS2 or FTP. `--dry-run` prints the body that would be sent without creating anything.

The *Celigo APIs* connector's scaffold lists no field to set, but the create is refused without `accessScope` -- add it to the body (SKILL.md, Minimum Required Fields). `celigo platform get v1/accessScope/connections/<id>` reads the stored scope back, since the connection document never carries it.

To create at a given concurrency, put the level in `<type>.targetConcurrencyLevel`: a create gets auto-recover unless the body sends `autoRecoverRateLimitErrors: false`, and with it on the body's `<type>.concurrencyLevel` is replaced by the target, or by the adaptor default without one (HTTP 25, so a body asking for 10 can run at 25). `celigo connections get <id>` shows what was stored (SKILL.md, gotcha 11).

## 6. Test the connection

```bash
celigo connections authorize <id> [--timeout <seconds>] [--print-url]    # authorization-code OAuth connections, before the first ping
celigo connections ping <id>
celigo connections suiteapp-status <id>    # NetSuite: is the Celigo SuiteApp or legacy bundle installed, live
```

`authorize` opens the provider's authorization page in your browser (`--print-url` prints the URL instead -- its `redirect_uri` is what the provider's app must list), waits until the connection no longer needs authorization (`--timeout` defaults to 180 seconds), then pings it. The authorization errors are in SKILL.md, Common Errors. `ping` reads the test's body, since a failed test still answers HTTP 200: it prints the errors and `Ping failed: <code> <message>` and exits 1; against a host that never answers, it can run past the CLI's 30-second request timeout instead. `ping --distributed` pings the Celigo distributed adaptor installed behind a NetSuite or Salesforce connection (the SuiteApp or bundle, or the Salesforce package) rather than the connection itself, and `connections suiteapp-status <id>` checks live whether the Celigo SuiteApp and the legacy bundle are installed in the NetSuite account, and which versions -- `netsuite.suiteAppInstalled` is only a snapshot.

On NetSuite, Salesforce, and RDBMS connections, read the connected application's native metadata through the connection:

```bash
celigo metadata types <connectionId>                  # NetSuite record types and saved searches, Salesforce sObjects, RDBMS tables
celigo metadata fields <connectionId> <entityType>
```

## Connection Operations

```bash
# CRUD
celigo connections list
celigo connections get <id>
celigo connections create < connection.json
celigo connections update <id> < connection.json
celigo connections delete <id>

# Targeted changes (the PATCH whitelist -- see Writes above)
celigo connections set <id> <field>=<value>

# Test connectivity
celigo connections ping <id>

# OAuth authorization (opens browser for OAuth flow)
celigo connections authorize <id> [--timeout <seconds>] [--print-url]

# Debug
celigo connections enable-debug <id> [--duration <minutes>]
celigo connections disable-debug <id>
celigo connections debug-logs <id>

# Integration-level connection management
celigo integrations register-connections <integrationId> <connectionIds...>
celigo integrations deregister-connections <integrationId> <connectionIds...>

# Replace a connection: every step of a flow, API, or Tool, or one export or import
celigo flows replace-connection <flowId> <oldConnectionId> <newConnectionId>
celigo apis replace-connection <apiId> <connectionId> <newConnectionId>
celigo tools replace-connection <toolId> <connectionId> <newConnectionId>
celigo exports replace-connection <exportId> <newConnectionId>
celigo imports replace-connection <importId> <newConnectionId>
```

`apis connections <id>` and `tools connections <id>` list an API's or Tool's connections before you replace one. Same type isn't enough for HTTP -- see SKILL.md, Connection Operations.

`connections list --integration <id>` lists one integration's connections. `connections delete` and `integrations deregister-connections` ask for confirmation; `-y` skips it.

A refused delete names every blocker, and `connections dependencies <id>` lists them before you try: exports and imports on the connection, their flows, connections borrowing its concurrency, and the integrations it's registered on (registration alone doesn't block). `celigo recycle-bin restore <id>` brings a deleted connection back within 30 days; `celigo recycle-bin purge <id>` is refused while a binned flow or step still points at it, so purge the flows, then the exports and imports, then the connection.

## Credential Discipline & Runtime Behavior

### Online / offline

```bash
celigo connections ping <id>
celigo connections get <id>        # offline: true -- the connection is offline
```

### Connections as concurrency queues

```bash
celigo connections get <id>                                   # queues[].size -- messages waiting on this connection
celigo connections set <id> http.concurrencyLevel=25          # use the connection's own type block
celigo connections set <id> http.targetConcurrencyLevel=25    # instead, while autoRecoverRateLimitErrors is true
```

### Auto-recover rate-limit errors

```bash
celigo connections set <id> autoRecoverRateLimitErrors=true http.targetConcurrencyLevel=<n>   # re-enable with the target in the same PATCH: on its own it copies the current level (usually 1) into the target
celigo connections set <id> autoRecoverRateLimitErrors=false http.concurrencyLevel=<n>   # turn it off and set the level in one atomic PATCH
celigo connections audit <id>                                 # the connection's audit log, where the concurrency adjustments appear
```

### Borrowing concurrency

```bash
celigo connections set <borrowerId> _borrowConcurrencyFromConnectionId=<parentId>
celigo connections set <parentId> http.targetConcurrencyLevel=<the system's limit>   # while the parent's autoRecoverRateLimitErrors is true
celigo connections set <parentId> http.concurrencyLevel=<the system's limit>         # instead, when it is false
celigo connections set <borrowerId> _borrowConcurrencyFromConnectionId=null     # stop borrowing
```

### Wire-level debug logging

```bash
celigo connections enable-debug <id> [--duration <minutes>]   # default and maximum 60 minutes
celigo connections debug-logs <id> [--resource <exportOrImportId>]
celigo connections disable-debug <id>
celigo connections delete-debug-logs <id>                     # clear the captured logs
```

`enable-debug` PATCHes `debugDate` to now plus `--duration`, and `disable-debug` removes it. `debug-logs --resource <exportOrImportId>` narrows the shared log stream to one export's or import's traffic. `debug-logs` prints the captured requests' credentials (credential headers, a URL's userinfo and credential query parameters) as `********`. In an AS2 connection's entries, a credential property printed as a single-line string and the userinfo and credential query parameters of a `uri` or `url` string print as `********`, while a credential printed as a list, an object or a number, and each line after the first of a string printed over several lines, still print in clear, so read an AS2 entry before you share it.

## iClients

```bash
# CRUD
celigo iclients list
celigo iclients get <id>
celigo iclients create < iclient.json
celigo iclients update <id> < iclient.json
celigo iclients delete <id>

celigo iclients set <id> oauth2.failPath=<path>     # the only field set can change
celigo iclients dependencies <id>                   # what references the iClient -- check before deleting or rotating it
```

An `iclients update` carries every secret field in plaintext, never the `******` it read -- see Writes above.

`iclients dependencies` doesn't list a connection in the recycle bin, which still blocks `iclients delete` -- purge it first (`celigo recycle-bin purge <connectionId>`). An iClient delete is permanent.

### 3. Reference from the connection

Set `_iClientId` on the connection with `connections update` (it isn't a `set` field, so this is a full update with every secret re-entered -- see Writes above), then authorize the connection:

```bash
celigo connections authorize <connectionId>
```

## Common Errors

For `401 Unauthorized` on an OAuth connection, and for OAuth `invalid_grant`, re-authorize: `celigo connections authorize <id>`.
