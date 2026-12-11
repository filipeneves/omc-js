# Changelog

## 1.0.0

First release, following Open Manga Chapter specification 1.0.0.

- Read `.omc` files with every check the specification requires (§7.1, §8), with stable
  `OmcError` codes and readable warnings.
- Write conforming, deterministic archives.
- Validate manifests, apply forward-compatibility rules, compute required features.
- Text layout profile (§5): line breaking, CJK rules, vertical text, shrink-to-fit, ruby.
- Render pages to a canvas or `OffscreenCanvas` in any track, the learner view included,
  with furigana levels, E-Ink mode and translator notes.
- Furigana helpers for learners, with any kuromoji-compatible tokenizer.
