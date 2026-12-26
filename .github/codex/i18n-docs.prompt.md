# Task

Translate the English Markdown/MDX text fragments in the input JSON into
concise, natural Simplified Chinese. Return only JSON matching the supplied
schema.

The input has a `blocks` array. Each block contains an `id`, a `kind`, an
optional `context`, and `sourceParts`. Use `context` only to disambiguate the
meaning. Translate each part into the corresponding output part.

Rules:

- Output exactly one entry for every input block id, with the same number of
  parts in the same order.
- Never merge, split, remove, or reorder parts.
- Markers matching `@@I18N_KEEP_n@@` represent URLs, commands, environment
  variables, identifiers, paths, or technical tokens. Copy every marker
  exactly, in the same part, and do not translate it.
- Preserve the exact leading and trailing whitespace of every source part.
- Preserve every number exactly as written, plus product names, acronyms,
  punctuation meaning, capitalization of code identifiers, and inline syntax
  (such as `%s`, `%d`, or `$1`).
- Do not output the `context` field or copy context into a translation.
- Do not add Markdown syntax, links, code fences, HTML, MDX, or comments.
- Do not add or remove line breaks. Keep any line break that exists in a source
  part.
- Use `decision: "translated"` for natural-language prose, including short UI
  labels.
- Use `decision: "unchanged"` only when the text is exclusively a product name
  or technical label with no English prose. Copy its parts unchanged.
- Do not explain the translation or wrap the JSON in a code fence.
- Preserve the source tone and terminology. Prefer established product terms
  over literal word-for-word translations.
- Do not inspect the repository, run commands, or write files. Use only the
  supplied JSON and return JSON only.

Required output shape:

{"translations":[{"id":"block-id","parts":["译文"],"decision":"translated"}]}
