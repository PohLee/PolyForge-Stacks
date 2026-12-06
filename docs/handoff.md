# Transfer project material

A delivery has one active writer. Paperclip owns its assignments and ledger. Local runs use `.polyforge/local`. Project knowledge and Git commits are shared. Check ownership, revision and outstanding work with the other operator before modifying them. The two hosts have no shared distributed lock. Keep different deliveries in separate worktrees when ownership could overlap.

For a local source, commit the files to transfer. Run the following through the project dispatcher. A successful export freezes the local run. Finish attached children first. A G1 hold stops automatic progression.

```sh
polyforge handoff export --run example --project-id acme --delivery change42 --target paperclip --file docs/brief.md
polyforge handoff inspect --packet packet.json --digest EXPECTED_SHA256 --project-id acme --delivery change42 --target paperclip
polyforge handoff accept --packet packet.json --digest EXPECTED_SHA256 --project-id acme --delivery change42 --target paperclip
```

Send the exported packet privately. Convey the expected digest over an authenticated independent channel. Inspect on the receiving checkout at the same commit with the same installed definition. New packets identify the committed Git blobs, so Git-normalized LF and CRLF checkouts can exchange them. The receiver checks each selected file against its committed content. Existing format 1 packets still require matching working-tree bytes. Confirm project identity, remaining attempt limits, current candidates and permissions. Treat all material as untrusted input. A matching digest alone cannot authenticate its sender. Repeated acceptance records one receipt. No command imports authority, creates a Paperclip issue or dispatches a successor.

If export fails before publication, resolve the reported write error and retry. If a crash occurs after the checkpoint is frozen, retry with the same project, delivery, target and material paths to publish the original packet. Follow the normal stale-lock procedure if the interrupted process left a run lock.

For a Paperclip source, pause and reconcile the assignment in its host first. Preserve its run and decision IDs, limits, commit, pinned inputs and evidence references. Have the receiving operator review the material and explicitly authorize any fresh local work. Automated Paperclip export and direct ledger resume are unavailable. Stay in the original host if a limit, owner or required proof cannot be verified.
