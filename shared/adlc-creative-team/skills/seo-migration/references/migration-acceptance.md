# Migration acceptance criteria

| Area | Evidence required |
|---|---|
| Map coverage | Each known legacy URL has an expected outcome and destination or retirement reason. High-value URLs have been reviewed individually. |
| HTTP behavior | Kept pages return the intended 200 response. Moved pages go directly to a relevant final 200 through one permanent redirect. Retired pages return the planned 404 or 410. Review variations, historic redirects, parameters, assets, and locale paths. |
| Indexing and discovery | Priority public pages can be fetched and indexed. Canonicals, sitemaps, internal links, and applicable language annotations agree. Restricted content follows the intended access rules. |
| Content | Verify that priority searches still get an appropriate answer. Compare titles, headings, access paths, relevant structured content, and assets with external links. Record intentional changes. |
| Business flows | Complete an end-to-end lead, booking, or order test. Verify receipt and source data. Confirm who can recover the previous release and what triggers recovery. |
| Post-launch checks | Capture production evidence and baseline snapshots. Assign ownership for indexing, clicks, error rates, and qualified leads. |

Before release, resolve incorrect destinations on priority URLs, production indexing blocks, widespread 5xx errors, and failures on core paths. After release, use the approved impact and recovery thresholds to choose a hotfix or rollback.

[Google Search Central site move guidance](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes)
