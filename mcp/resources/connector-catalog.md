---
uri: celigo://resources/connector-catalog
name: Connector Catalog
description: >-
  List of supported connection types, export adaptor types, import
  adaptor types, and pre-built connectors (550+ HTTP connectors, 590+
  trading partner connectors, 340+ marketplace templates).
mimeType: text/markdown
---
# Celigo Connector Catalog

## Overview

Celigo supports connecting to virtually any system through a combination of native connectors, pre-built HTTP connectors (550+), and trading partner connectors (590+). This catalog covers the built-in connection types and adaptor types available.

This server has no tool that lists every pre-built HTTP connector: `get_schema` with `target='connector'` and a connector's name or id returns that connector's definition, and the CLI's `celigo http-connectors match <url-or-name>` searches the catalog. (Trading partner / EDI connector tools are deferred from the current MCP scope; consult the Celigo UI or marketplace for the EDI catalog.)

## Connection Types

| Connection Type | `type` value | Target Systems | Auth Methods |
|----------------|-------------|----------------|-------------|
| **HTTP/REST/GraphQL** | `http` | Any REST, GraphQL, or webhook-based API | OAuth 2.0, token (API key), basic, custom headers, OAuth 1.0, JWT bearer, AWS IAM, cookie, WSSE, digest; optional client certificate |
| **NetSuite** | `netsuite` | Oracle NetSuite ERP | Token-based auth, `token-auto` (Celigo-managed, recommended) or `token` (the customer's own tokens); or `oauth`, a certificate-signed client-credentials grant that runs RESTlet-based steps only (a SuiteTalk step is refused with 400 `netsuite_oauth2_soap_not_supported`) |
| **Salesforce** | `salesforce` | Salesforce CRM | OAuth 2.0 through Celigo's Connected App, or the customer's own through an iClient (`salesforce._iClientId`); refresh-token or JWT bearer flow (`oauth2FlowType`) |
| **RDBMS** | `rdbms` | SQL Server, Azure Synapse, Microsoft Fabric Warehouse, MySQL, MariaDB, PostgreSQL, Oracle, Snowflake, BigQuery, Redshift | Per database: user and password; Snowflake key pair; BigQuery service account; Redshift access keys or an AWS IAM role iClient; SQL Server or Azure Synapse user or Azure service principal; Fabric (`fabric`) the service-principal iClient in `_iClientId`, with `fabric.workspaceId` required. Oracle runs only through an on-premise agent (`_agentId` or `_agentGroupId`) |
| **JDBC** | `jdbc` | Active Directory, Databricks, DB2, and other JDBC-compatible databases | Username/password, connection string |
| **MongoDB** | `mongodb` | MongoDB, MongoDB Atlas | Host list (`host:port` entries), username and password |
| **DynamoDB** | `dynamodb` | Amazon DynamoDB | IAM access key pair |
| **FTP** | `ftp` | FTP, SFTP, FTPS servers | Username/password, SSH key. Optional PGP encryption |
| **S3** | `s3` | Amazon S3 | IAM access key pair, or an IAM role through an AWS IAM iClient |
| **Filesystem** | `filesystem` | Local/on-premise filesystem | Requires on-premise agent (`_agentId`) |
| **AS2** | `as2` | AS2 EDI partners | Certificate-based |
| **VAN** | `van` | Celigo VAN (EDI hub) | Celigo-managed |
| **MCP** | `mcp` | AI tool servers (MCP protocol) | Token, OAuth 2.0, or custom headers. OAuth's `clientRegistration` is `"automatic"` (no iClient; sending `_iClientId` with it fails 422 `mcp_client_registration_conflict`) or `"preregistered"` (the iClient in `http._iClientId`) |
| **Wrapper** | `wrapper` | Stack-deployed custom connectors | Stack-defined |

> **Note:** The `rest` connection type is legacy — always use `http` for new REST/GraphQL connections.

## Export Adaptor Types

Exports fetch data from external systems. Choose based on the source system:

### Record-Based Exports
Actively fetch batches of records from an API or database on a schedule.

| Adaptor Type | Source System | Key Capabilities |
|-------------|--------------|-----------------|
| `HTTPExport` | REST/GraphQL APIs | Pagination, delta sync via Handlebars, file mode for cloud storage |
| `NetSuiteHTTPExport` | NetSuite ERP | REST APIs: SuiteQL, REST record endpoints, custom RESTlets (`nsDomainType`) — the default for NetSuite exports and lookups |
| `NetSuiteExport` | NetSuite ERP | Saved searches via Celigo's SuiteApp/bundle RESTlets, listeners, file cabinet |
| `SalesforceExport` | Salesforce CRM | SOQL, Bulk API, real-time listeners (Celigo package plus an Apex trigger per object) |
| `RDBMSExport` | SQL databases | SQL SELECT, delta via date columns |
| `MongodbExport` | MongoDB | Aggregation pipeline, find queries, change streams |
| `JDBCExport` | JDBC databases | SQL queries via JDBC driver |
| `DynamodbExport` | Amazon DynamoDB | Scan, query operations |
| `WrapperExport` | Stack connectors | Custom pre-built adaptor (Walmart, BigCommerce) |

### Listener Exports
Receive data pushed from an external system — no polling.

| Adaptor Type | Source System | Key Capabilities |
|-------------|--------------|-----------------|
| `WebhookExport` | Any webhook sender | Inbound HTTP listener, no connection required |
| `AS2Export` | AS2 EDI partners | EDI file reception |
| Distributed exports | NetSuite, Salesforce | Real-time listeners — NetSuite: a Celigo user event script the platform deploys (needs the SuiteApp or bundle); Salesforce: the Celigo package plus a customer-deployed Apex trigger |

### File Transfer Exports
Read and optionally parse files from remote storage.

| Adaptor Type | Source System | Key Capabilities |
|-------------|--------------|-----------------|
| `FTPExport` | FTP/SFTP servers | CSV, XML, JSON, XLSX, EDI file parsing |
| `S3Export` | Amazon S3 | Object retrieval with parsing |
| `FileSystemExport` | Local filesystem | Requires on-premise agent |
| `SimpleExport` | Manual upload | Data loader, no connection needed |

## Import Adaptor Types

Imports write data to external systems. Choose based on the destination system:

### Record-Based Imports
Submit structured records to APIs, databases, or ERPs.

| Adaptor Type | Destination System | Key Capabilities |
|-------------|-------------------|-----------------|
| `HTTPImport` | REST/GraphQL APIs | POST, PUT, PATCH, DELETE; connector-assisted or manual |
| `NetSuiteDistributedImport` | NetSuite ERP | High-performance SuiteApp writes (add, update, upsert, delete, attach, detach) — the default when the SuiteApp or bundle is installed |
| `NetSuiteHTTPImport` | NetSuite ERP | REST record writes (`nsDomainType`), Mapper 2.0 — when neither the SuiteApp nor the bundle is installed |
| `SalesforceImport` | Salesforce CRM | SOAP, REST, Bulk, Composite Record API |
| `RDBMSImport` | SQL databases | `per_record`, `bulk_insert`, or `bulk_load` query types |
| `MongodbImport` | MongoDB | Insert, update, upsert, delete |
| `DynamodbImport` | Amazon DynamoDB | Put, update, delete items |
| `JDBCImport` | JDBC databases | SQL insert/update via JDBC |
| `WrapperImport` | Stack connectors | Custom pre-built adaptor |

### File-Based Imports
Write or upload files to remote storage.

| Adaptor Type | Destination System | Key Capabilities |
|-------------|-------------------|-----------------|
| `FTPImport` | FTP/SFTP servers | CSV, XML, JSON, XLSX, EDI file generation and upload |
| `S3Import` | Amazon S3 | Object upload |
| `AS2Import` | AS2 EDI partners | EDI file transmission |
| `FileSystemImport` | Local filesystem | Requires on-premise agent |
| `HTTPImport` (file mode) | Cloud storage APIs | Google Drive, Box, Dropbox, Azure Blob file upload |

### AI Imports
Invoke AI models for classification, extraction, or safety checks.

| Adaptor Type | Purpose | Key Capabilities |
|-------------|---------|-----------------|
| `AiAgentImport` | LLM processing | Any provider in the `aiAgent.provider` enum; structured output, tool use, reasoning |
| `GuardrailImport` | Safety checks | PII detection, content moderation, custom AI validation |

### Utility Imports
| Adaptor Type | Purpose | Key Capabilities |
|-------------|---------|-----------------|
| `ToolImport` | Invoke a Celigo Tool | Reusable operation blocks |

## Pre-Built Connectors

### HTTP Connectors (550+)
Pre-built connector definitions for common REST APIs. These provide pre-configured auth templates, base URLs, endpoint definitions, and resource schemas. Popular connectors include:

Shopify, Stripe, HubSpot, Salesforce Marketing Cloud, Microsoft Dynamics 365 Business Central, QuickBooks Online, Xero, Zendesk, ServiceNow, Jira, GitHub, Slack, Google Workspace, Amazon (Seller/Vendor Central), eBay, Magento, BigCommerce, WooCommerce, Square, PayPal, Twilio, SendGrid, Mailchimp, DocuSign, Box, Dropbox, Google Drive, OneDrive, Coupa, SAP, Workday, and many more.

Look one up with `get_schema` (`target='connector'` and the connector's name or id; `target='connector_openapi'` for its REST surface).

### Trading Partner Connectors (590+)
Pre-configured connection templates for onboarding EDI trading partners. Cover X12 and EDIFACT document standards including:

- **X12:** 850 (Purchase Order), 810 (Invoice), 856 (Ship Notice), 997 (Acknowledgment), 820 (Payment), 855 (PO Acknowledgment), 860 (PO Change), and more.
- **EDIFACT:** ORDERS, INVOIC, DESADV, CONTRL, APERAK, and more.

> EDI / trading partner connector lookup tools are not exposed by the current MCP scope. Browse the catalog via the Celigo UI when working on EDI integrations.

## Marketplace Templates (340+)
Pre-built integration templates that can be installed directly into an account. Templates provide complete flow configurations for common integration patterns between popular applications.

Use `list_marketplace` to browse them (set `_id` to preview one template's blueprint) and `install_template` to install one, with a `connectionMap` keyed by the preview's connection ids; Integration Apps, and templates whose preview `Integration` lists a `template_zip` install step (most published templates), install from the Celigo UI. Always check templates before building integrations from scratch.
