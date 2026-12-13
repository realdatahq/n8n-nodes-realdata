# n8n-nodes-realdata

This is an n8n community node. It lets you use the Real Data Tech Stack API in your n8n workflows.

Real Data tells you which technologies a website uses (with categories, evidence and first and last seen dates), the SaaS accounts its DNS verifies, its email provider, SPF and DMARC. It also lists every company in its crawl that uses a technology, and shows which sites added or removed a technology and when.

[Installation](#installation)  
[Operations](#operations)  
[Credentials](#credentials)  
[Compatibility](#compatibility)  
[Usage](#usage)  
[Resources](#resources)  
[Version history](#version-history)

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community nodes documentation. The package name is `n8n-nodes-realdata`.

## Operations

**Tech Stack**

* Look Up Domain: the technologies, SaaS accounts, email provider, SPF and DMARC of one domain. 1 lookup per successful call; invalid domains and unreachable sites are not counted. Results are cached per domain for 7 days.
* Get Changes: domains that added or removed a technology (or every change on one domain), with dates, evidence and confidence. 10 lookups per returned row; an answer with no rows uses none.

**Company List**

* Get: a signed CSV link with every company in our crawl that uses a technology, with domain, rank, first and last seen dates, category and country guess. 1 lookup per row, never more than 1,000 lookups per list and key. The link works for 7 days. Browse the lists at [realdatahq.com/companies-using](https://realdatahq.com/companies-using).

**Bulk Job**

* Create: start a job of up to 10,000 domains. 1 lookup per domain we could look up; invalid domains, duplicates and unreachable sites are not charged. Add a webhook URL to get a signed event when the job ends.
* Get Status: the job status. Each call also looks up the next 10 domains of an open job, so polling moves the job along. Our runner also works on open jobs every hour.
* Get Results: the finished items, as one n8n item per domain. Uses no lookups. Results are kept 30 days.

**Account**

* Get Usage: lookups used and left on your key. Uses no lookups.

## Credentials

You need a Real Data API key (it starts with `rd_`).

1. Buy a lookup pack at [realdatahq.com/tech-stack-api#packs](https://realdatahq.com/tech-stack-api#packs): 1,000 lookups for $3, 10,000 for $15 or 50,000 for $60, one payment, no subscription.
2. The key shows once right after payment. Copy it.
3. In n8n, create a new **Real Data API** credential and paste the key. n8n checks it with a call that uses no lookups.

To add lookups later, buy another pack with your key in the field; the lookups land on the same key.

## Compatibility

Requires n8n 2.46.1 or later (the bulk job operations use `toPathSegment`). Tested with the n8n node CLI build and lint.

## Usage

* **Enrich leads:** put a Look Up Domain step after any node that outputs a company domain, then filter on the technologies you sell against.
* **Find churned customers of a competitor:** Get Changes with Technology set to the competitor and Change set to Removed, on a weekly Schedule Trigger.
* **Build a prospect list:** Company List Get with a technology such as `hubspot`, then an HTTP Request node to download the CSV from the returned `url`.
* **Score thousands of domains:** Bulk Job Create, then a Wait and Get Status loop until `status` is `done`, then Get Results.
* **AI agents:** the node can be used as a tool by the n8n AI Agent, so an agent can look up a company's tech stack on its own.

Errors come back as JSON with `error.code` and `error.message`. `401 invalid_api_key` means the key is wrong; `429 quota_exhausted` means the key has no lookups left and includes a link to buy more.

## Resources

* [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
* [Real Data Tech Stack API reference](https://realdatahq.com/docs/tech-stack-api)
* [OpenAPI spec](https://realdatahq.com/openapi.json)

## Version history

* 0.1.0: first release with Tech Stack lookup and changes, Company List, Bulk Job and Account usage.
