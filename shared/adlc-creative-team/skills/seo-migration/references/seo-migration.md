# SEO migration workflow

Use for redesigns on existing URLs, URL changes, domain moves, or a change of publishing system.

| Phase | Actions | Completion evidence |
|---|---|---|
| 1. Classify change | List changes to domains, paths, content, assets, navigation, locales, publishing, and measurement. Flag high-value pages. Consider phasing domain, content, and visual changes when possible. | Scope, owners, release window, and priority pages are agreed. |
| 2. Save the baseline | Combine sitemap and crawl, content exports, search data, analytics landing pages, backlinks, AI citations, and links from ads, emails, and documentation. Use up to 12–16 months of search history when available and a comparable 4–13 week business window. Annotate seasonality. | Dated baseline files, provenance, coverage gaps, and URL/query/channel groupings. |
| 3. Map and preserve | Assign 200 for retained URLs, 301 or 308 for permanent moves, and 404 or 410 for retirements with no equivalent. Preserve answers to important queries. Repoint internal links and preserve useful assets. Check locale links and canonicals where applicable. | Every known URL has an expected outcome and a reason. Priority content preserves intent. |
| 4. Check staging | Restrict staging access. Batch-test the old URLs and inspect priority pages manually. Review release indexing settings, canonicals, sitemap, and transactional actions with representative devices. Document recovery steps. | [Acceptance criteria](migration-acceptance.md) pass and [redirect map](../assets/redirect-map.md) holds test evidence. |
| 5. Launch and retest | Coordinate the site and redirect release with the authorized release owner. Check high-value old URLs, representative templates, and actual business actions. Submit the production sitemap. For applicable domain or subdomain moves, check the search service's change-of-address guidance. | Confirmed production behavior and an on-call owner. |
| 6. Monitor | Watch errors closely on day one, important deviations daily in week one, and trends weekly after. Where useful, review at days 30, 60, and 90. Compare impressions, clicks, indexing, errors, and qualified inquiries by page, query, or channel. | Material anomalies are resolved or assigned, and redirect maintenance has an owner. |

## Diagnose deviations

- If many pages disappear or fail, inspect production accessibility, indexing directives, sitemap, canonical targets, and service health. Trigger recovery when the issue exceeds the team's agreed impact or recovery threshold.
- If a single group loses visibility, inspect that template's status, mappings, content intent, links, and language signals. Sample the affected group after repair.
- If search holds but qualified leads drop, test actual form delivery, booking, mobile contact, traffic mix, and measurement before attributing the decline to search.
- Track normal fluctuations separately from confirmed failures. Google generally advises keeping permanent redirects for at least a year. Retain mappings longer where users or valuable external links still rely on them.

[Google Search Central site move guidance](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes)
