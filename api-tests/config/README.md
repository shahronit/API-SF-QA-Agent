# config/

Per-project, per-environment settings exported from the platform (`export-assets.js`).

These files contain **no secrets** — only identifiers such as API version, instance URL, Commerce short code / site id, credential **prefix** (e.g. `SF_ACME_QA_`, `SFCC_GW_`), and SLA hints. Credentials are supplied at runtime from environment variables or CI secrets (`SF_*`, `SFCC_*`, `HTTP_*`, `JIRA_*`).
