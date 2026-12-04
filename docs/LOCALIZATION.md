# Languages and localization

StickerJam supports English, simplified Chinese, traditional Chinese, Japanese,
Korean, Spanish, French, German, Portuguese, Arabic, Hindi, and Indonesian.
Language names appear in their own language in the navigation selector. Arabic
uses right-to-left document layout; sticker sheet coordinates and image editing
controls retain their physical order.

## Language selection and URLs

`src/i18n/locales.json` is the canonical list of languages. The Next middleware,
Cloudflare static Worker, page build, navigation, and deployment verification use
the same registry. The selected `NEXT_LOCALE` cookie takes priority over the
browser's weighted `Accept-Language` preferences. Unsupported browser languages
fall back to English. Regional preferences map to their supported language;
traditional Chinese regions or an explicit Hant script map to `zh-TW`, while
Hans maps to `zh`.

Public URLs remain prefix-free (`/studio`, `/pricing`, and so on). Links such as
`/ja/studio` save the language preference and redirect to `/studio`, preserving
query parameters. Switching languages keeps the current path, query, and hash.
The preference cookie lasts one year. Static HTML and React Server Component
responses are private and vary by cookie and browser language to prevent one
visitor's language from being served to another.

Because all languages share these public URLs, we do not advertise separate
`hreflang` alternatives or language-specific canonical URLs. Localized document
titles, descriptions, and `lang` attributes describe the selected experience;
language-specific indexable URLs would require a separate routing decision.

## Updating translations

Messages live in `src/messages/<locale>.json`. Update all supported catalogs when
adding user-facing copy, preserving interpolation placeholders. UI language and
the language of text generated inside a sticker are separate choices. Do not
translate stable IDs, payment amounts, model instructions, file formats, or user
input when changing interface copy. Prices are still charged in USD; localizing
the interface does not add other billing currencies.

Existing UI prose and preset labels use `useCopy()` on the client and
`createCopy(messages)` on the server. Pass the English source text and named
values separately: `copy("Download {count} stickers", {count})`. Its stable
`copyKey(sourceText)` identifies the entry in each catalog's `copy` namespace.
Translate templates before inserting values; do not hash an already interpolated
string. Unknown user-authored text is preserved verbatim. Catalog tests enforce
literal copy coverage, key uniqueness, placeholders, and complete language parity.

## Sticker text and checkout

All 12 languages are available as independent sticker caption languages, alongside
the no-text option. A new draft starts in the interface language; changing the
interface preserves the draft's selected caption language, edited text, poses, and
owned reference photos. Changing caption language updates preset captions while
preserving user-written captions. The action editor displays translated preset
descriptions without altering the underlying generation instructions.

`src/config/captions.mjs` owns caption validation and Unicode limits.
`src/config/preset-captions.json` supplies the 303 distinct preset captions across
the 19 theme packs (including 7 regional local-pick packs) in the 10 added
languages; simplified Chinese and English retain the curated presets.
`src/config/markets.ts` maps each of the 12 locales to its market-tailored default
art style, recommended style/theme ordering, default store export platform
(including KakaoTalk and iMessage), and cultural/typography prompt guidance.
Update these configs together when adding a caption language, regional pack, or
preset. Captions allow 24 grapheme clusters (visible characters), so emoji
sequences, accents, and Indic syllables remain intact. The API also enforces a raw
input size limit. Existing saved packs and drafts remain valid; the database
already stores caption modes as text, so this change requires no migration.

AI theme planning requests action descriptions in the interface language and
captions in the selected caption language. Image prompts preserve the submitted
caption text and specify Arabic text direction without reversing sheet indices.
Model rendering quality can vary by script; this does not guarantee perfect text
in every generated image.

Checkout passes the chosen language and localized product details to Stripe.
Stripe Checkout currently does not offer Arabic or Hindi UI in the installed SDK;
for those two languages Stripe negotiates its own supported language automatically.
Amounts and currency remain unchanged.

The expanded translations were assisted by language models. Native-speaking
review is recommended for linguistic nuance, particularly legal text and
specialized image-editing terms. Translation does not change the stated service
or privacy policy.

## Checks

- `node --test tests/locales.test.mjs` verifies browser/cookie negotiation,
  Chinese script matching, all public static routes, redirects, RSC, and HEAD.
- `npm run test:localization-ui` runs against a built local Worker at
  `http://127.0.0.1:4387` (override with `LOCALIZATION_UI_ORIGIN`). It checks all
  language selections, persistence, route changes, mobile widths, and Arabic
  direction. Authentication is a local fixture; no paid services are called.
- `npm run cf:build` must produce every public page in every registered locale.
- `node --test tests/caption-languages.test.mjs tests/generation.test.mjs` covers
  complete preset captions, Unicode limits, multilingual prompts, saved drafts,
  API validation before credit charges, and checkout locale forwarding.
- The normal release workflow's `npm run verify:deployment` checks the exact
  deployed build for all registered languages and public pages.

Add a language to the registry and provide its complete catalog together. Adding
only a selector option is insufficient: every static route must exist and all
language checks must pass before release.
