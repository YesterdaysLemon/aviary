# Provenance policy

Canopy Slice treats provenance as product data, not an implementation detail.
Each generated specimen must remain traceable from its catalog card to source
tasks and validation evidence.

## Required record

An admitted bird stores:

- common and scientific species names and selection source
- generation and publication timestamps
- exact prompt template revision and rendered prompt
- random seeds where the provider exposes them
- provider, model version, workflow stages, and provider task IDs
- reference and multiview image hashes
- accepted raw GLB hash and byte count
- optimized derivative hashes, LOD, triangles, materials, and textures
- validator version, report hash, policy version, and gate results
- credits estimated, reserved, reported, and reconciled
- automatic decision and every curator approval, rejection, hide, or restore
- known provider terms associated with the generation date

Secrets, bearer headers, signed temporary URLs, and full provider responses that
may contain either are explicitly excluded.

## Public disclosure

The public catalog labels models as AI-generated artistic interpretations. It
shows the provider/model, generation date, status, and technical provenance
without presenting generated anatomy as a scientific scan. Optional eBird and
Wikimedia metadata are attributed separately and never imply endorsement of
the generated model.

## Retention

Accepted raw masters and their provenance records are retained so improved
derivatives can be produced without paying to regenerate. Public derivatives
are immutable. Hiding changes catalog visibility but does not destroy audit
history. Rejected quarantine files follow the operator retention window and
are never served publicly.

The three demonstration specimens are the exception to runtime-volume-only
storage: accepted masters, validation summaries, and provenance manifests are
committed under `seed-assets/initial`, with optimized hashed derivatives under
`public/birds`. A fresh installation imports those records without contacting a
paid provider.

## Rights and redistribution

Operators must verify provider output rights for their plan and jurisdiction.
The repository's MIT license covers project source code; it does not
automatically relicense generated assets or third-party species metadata.
Export tooling should keep the provenance manifest beside every redistributed
GLB.

The bootstrap specimens were generated with paid Tripo API credits. Their
checked-in provenance records identify the account class, the applicable Tripo
Terms section, the terms URL, and the retrieval date. The repository-wide
[generated asset notice](../GENERATED_ASSETS.md) defines the covered paths and
records the non-exclusivity and non-infringement limitations. It is provenance
documentation, not a substitute for reviewing the current provider terms.
