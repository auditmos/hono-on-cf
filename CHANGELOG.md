# [2.2.0](https://github.com/auditmos/hono-on-cf/compare/v2.1.0...v2.2.0) (2026-12-29)


### Bug Fixes

* refuse -- in a deploy script, which cf ignored and deployed ([#88](https://github.com/auditmos/hono-on-cf/issues/88)) ([26ebaf4](https://github.com/auditmos/hono-on-cf/commit/26ebaf42edaecc5aa064d705076e4d7db06ca43a))
* the printed cf sign-in command works from the repository root ([#90](https://github.com/auditmos/hono-on-cf/issues/90)) ([3d68f67](https://github.com/auditmos/hono-on-cf/commit/3d68f673f3d1567381b8dca817fa3e61a7ffeeb5))


### Features

* add deploy:staging and deploy:production scripts ([#86](https://github.com/auditmos/hono-on-cf/issues/86)) ([7934062](https://github.com/auditmos/hono-on-cf/commit/79340622dd5cd56b1e402a746a6512cc5844bb47))

# [2.1.0](https://github.com/auditmos/hono-on-cf/compare/v2.0.2...v2.1.0) (2026-12-22)


### Bug Fixes

* **auth:** trust *.localhost URLs in dev wherever a request carries them ([#76](https://github.com/auditmos/hono-on-cf/issues/76)) ([37ca359](https://github.com/auditmos/hono-on-cf/commit/37ca359b1f39d2c32f51524d905615169c28cd86))
* **config:** restore a comment and test the dev-only PORTLESS_URL guard ([#76](https://github.com/auditmos/hono-on-cf/issues/76)) ([4b99db1](https://github.com/auditmos/hono-on-cf/commit/4b99db14310ccfa7f999f782f56bf5e661bad547))
* **dev:** leave CORS to the Worker and give PORTLESS=0 a script to run ([#76](https://github.com/auditmos/hono-on-cf/issues/76)) ([44cc254](https://github.com/auditmos/hono-on-cf/commit/44cc254baea84f71efd422833986eae8c1a5fa01))


### Features

* **auth:** accept and trust https://*.localhost origins in dev ([#76](https://github.com/auditmos/hono-on-cf/issues/76)) ([786cb88](https://github.com/auditmos/hono-on-cf/commit/786cb886196ea07dc5af740bdf1740e72882f0b8))
* **auth:** take the dev base URL from PORTLESS_URL ([#76](https://github.com/auditmos/hono-on-cf/issues/76)) ([387d9fb](https://github.com/auditmos/hono-on-cf/commit/387d9fbfac27228b5212f2d5fcb26b5986b072b0))
* **dev:** add dev:portless, on Node 24, with the port in the Vite config ([#76](https://github.com/auditmos/hono-on-cf/issues/76)) ([48bf7da](https://github.com/auditmos/hono-on-cf/commit/48bf7da5cdf3510bbb4553733c0e873c348dd23b))
* **init-project:** name the portless app after the project ([#76](https://github.com/auditmos/hono-on-cf/issues/76)) ([da74fb8](https://github.com/auditmos/hono-on-cf/commit/da74fb8ef3e910e3b1788ed1387591272e76d34b))

## [2.0.2](https://github.com/auditmos/hono-on-cf/compare/v2.0.1...v2.0.2) (2026-12-21)


### Bug Fixes

* **clients:** page the list in a fixed order and refuse a fractional limit ([cf2a9a4](https://github.com/auditmos/hono-on-cf/commit/cf2a9a456491a351a542209466e93ef4877e8964))

## [2.0.1](https://github.com/auditmos/hono-on-cf/compare/v2.0.0...v2.0.1) (2026-12-21)


### Bug Fixes

* **template:** make a freshly initialized project pass its own checks ([71f875b](https://github.com/auditmos/hono-on-cf/commit/71f875bb25589140aeac7e2d0eaefcc67b2993dd))

# [2.0.0](https://github.com/auditmos/hono-on-cf/compare/v1.17.2...v2.0.0) (2026-12-21)


### Features

* **cloudflare:** move from Wrangler to cf ([16619cf](https://github.com/auditmos/hono-on-cf/commit/16619cf12283350a1b4144878ee8ce66eddfc75f))


### BREAKING CHANGES

* **cloudflare:** the config is cloudflare.config.ts and the CLI is cf, which
needs its own `pnpm exec cf auth login`. Secrets must be declared in the
config's `secrets` to reach the Worker. .staging.vars and .production.vars are
now .dev.vars.staging and .dev.vars.production, and they also hold the
DATABASE_* values from packages/data-ops/.env.*, which nothing reads any more.
sync-secrets.sh is gone: the first deploy uploads secrets with --secrets-file,
and `cf workers secrets update` changes one. cf reads its credentials from
apps/data-service/.env, not from the .env in the repository root.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>

## [1.17.2](https://github.com/auditmos/hono-on-cf/compare/v1.17.1...v1.17.2) (2026-12-17)


### Bug Fixes

* **data-ops:** a failed seed writes one redacted seed_failed line ([655df75](https://github.com/auditmos/hono-on-cf/commit/655df75d1085bb2cbfde994ad51003d9d61c4e76))
* **data-ops:** the readiness check logs one health_check_failed line ([7647ad5](https://github.com/auditmos/hono-on-cf/commit/7647ad57ee0d17d75297a5e9ae562e2e1a780be1))
* **data-ops:** the unhandled_error record carries the error's cause ([9c633b4](https://github.com/auditmos/hono-on-cf/commit/9c633b47a0b0b41d1868b7951061b09c456aa8d7))
* **data-service:** register catchNonError after CORS, so a non-Error 500 carries its headers ([aa1c770](https://github.com/auditmos/hono-on-cf/commit/aa1c770e6c830b3589ffb6b3c833cbd759fdb7ae))

## [1.17.1](https://github.com/auditmos/hono-on-cf/compare/v1.17.0...v1.17.1) (2026-12-17)


### Bug Fixes

* **data-ops:** the readiness check's log line redacts secrets and query parameters ([1471e13](https://github.com/auditmos/hono-on-cf/commit/1471e13e0bb5bbc4fac00ca4337f3fd1fd6c4989))
* **data-service:** a thrown value that is not an Error gets the JSON 500 and a record ([246d7e4](https://github.com/auditmos/hono-on-cf/commit/246d7e4019194d984fa37df6b7b364adee0d43d6))
* **data-service:** an AppError with a status outside 400-599 is the logged generic 500 ([584a2fe](https://github.com/auditmos/hono-on-cf/commit/584a2fea0d34fdecf0648fc8894cc8b7c6979bf4))

# [1.17.0](https://github.com/auditmos/hono-on-cf/compare/v1.16.0...v1.17.0) (2026-12-17)


### Bug Fixes

* **data-ops:** no Better Auth log line carries a failed query's parameters ([1c62fc9](https://github.com/auditmos/hono-on-cf/commit/1c62fc9464e17652412aa22596f2b8360d31b2d9))
* **data-service:** a prepared response's headers follow tstack-on-cf's rule ([c8e8a77](https://github.com/auditmos/hono-on-cf/commit/c8e8a7749f84c3269b4b519f64eb393767795bfc))


### Features

* **data-service:** a throttled request's body carries retryAfter ([8bcfb35](https://github.com/auditmos/hono-on-cf/commit/8bcfb35d19018be83a6592000715788a7d7dd1bc))

# [1.16.0](https://github.com/auditmos/hono-on-cf/compare/v1.15.1...v1.16.0) (2026-12-17)


### Bug Fixes

* **data-ops:** a failed query's parameters never reach the log ([acd5eda](https://github.com/auditmos/hono-on-cf/commit/acd5eda509ded4b21e5f75c8d9117828f6b74866)), closes [#88](https://github.com/auditmos/hono-on-cf/issues/88)
* **data-ops:** redact each secret's percent-encoded form too ([653dedd](https://github.com/auditmos/hono-on-cf/commit/653dedd0b74239da11879beadaf7c8cd4f6aa16b))
* **data-ops:** redaction finds every secret on the original text, overlaps included ([aac0ec0](https://github.com/auditmos/hono-on-cf/commit/aac0ec037c9730488d9f7a1aaa9a775f5dca21ae)), closes [#81](https://github.com/auditmos/hono-on-cf/issues/81)
* **data-service:** an HTTPException's error follows the shared precedence ([5c65ec9](https://github.com/auditmos/hono-on-cf/commit/5c65ec9ac61993239ffe9a389fc6627f48ac7093))
* **data-service:** log the matched endpoint's pattern when a * middleware throws ([fa339de](https://github.com/auditmos/hono-on-cf/commit/fa339de8fa10bda5148f2e035446802c377f9f43))


### Features

* **data-service:** an unknown route answers the contract's JSON 404 ([442a81c](https://github.com/auditmos/hono-on-cf/commit/442a81c09521b73fb08b548c929cf53c7756532f))

## [1.15.1](https://github.com/auditmos/hono-on-cf/compare/v1.15.0...v1.15.1) (2026-12-17)


### Bug Fixes

* **lint:** [@ts-ignore](https://github.com/ts-ignore) fails lint, noTsIgnore is an error ([#72](https://github.com/auditmos/hono-on-cf/issues/72)) ([45d8b12](https://github.com/auditmos/hono-on-cf/commit/45d8b12dd0d8eb59ac661c0f1cf74bdb07ca343d))

# [1.15.0](https://github.com/auditmos/hono-on-cf/compare/v1.14.2...v1.15.0) (2026-12-16)


### Bug Fixes

* **data-service:** answer unexpected errors with a generic 500 body ([#67](https://github.com/auditmos/hono-on-cf/issues/67)) ([1686576](https://github.com/auditmos/hono-on-cf/commit/1686576c005044adbf972b402f7457f3d12a2145))
* **data-service:** keep every prepared Set-Cookie and only a string field ([#69](https://github.com/auditmos/hono-on-cf/issues/69)) ([fe3ca61](https://github.com/auditmos/hono-on-cf/commit/fe3ca61edcdb6c9293239420ea2685983f395eff)), closes [Context#newResponse](https://github.com/Context/issues/newResponse)
* **data-service:** keep only well-formed caller request ids ([#68](https://github.com/auditmos/hono-on-cf/issues/68)) ([02b260f](https://github.com/auditmos/hono-on-cf/commit/02b260fdc11dca90b6556a7389d1cf78f7f1e8bb))
* **data-service:** log an HTTPException of 5xx, never a 4xx ([#67](https://github.com/auditmos/hono-on-cf/issues/67)) ([fa84a76](https://github.com/auditmos/hono-on-cf/commit/fa84a767d13d0f50fc3a674fc8e6a287d0de6d84))
* **data-service:** log one unhandled_error record per unexpected error ([#67](https://github.com/auditmos/hono-on-cf/issues/67)) ([79a97af](https://github.com/auditmos/hono-on-cf/commit/79a97af7cbcb063425cfd57c2ab6e31f85cf1db5))
* **data-service:** prepared headers win in the real App, behind CORS ([#69](https://github.com/auditmos/hono-on-cf/issues/69)) ([4033aab](https://github.com/auditmos/hono-on-cf/commit/4033aab5dce55139fd398d37b4ba2f879b5bfb01))
* **data-service:** redact secret env values in the unhandled_error record ([#67](https://github.com/auditmos/hono-on-cf/issues/67)) ([9368fa5](https://github.com/auditmos/hono-on-cf/commit/9368fa57e8b468b7a70d6403731e0e9215891298))


### Features

* **data-ops:** add the errors module with AppError, unwrap and ErrorResponseSchema ([#69](https://github.com/auditmos/hono-on-cf/issues/69)) ([6ee2151](https://github.com/auditmos/hono-on-cf/commit/6ee2151837d30b9e3f24b7187a2acddf9dd249ea))
* **data-service:** client routes validate through validate(), answering the contract body ([#70](https://github.com/auditmos/hono-on-cf/issues/70)) ([77fdc96](https://github.com/auditmos/hono-on-cf/commit/77fdc96b00683df5024e7994fb3135dad11d83f4))
* **data-service:** give every HTTPException body a code and keep a prepared response ([#69](https://github.com/auditmos/hono-on-cf/issues/69)) ([6f372c7](https://github.com/auditmos/hono-on-cf/commit/6f372c7ef91d7ef9abdd250fe412ed84add3da2e))
* **data-service:** render a thrown AppError in onErrorHandler ([#69](https://github.com/auditmos/hono-on-cf/issues/69)) ([6eb2ed9](https://github.com/auditmos/hono-on-cf/commit/6eb2ed980823f18d6b7e12c8cf33009180e8bb29))
* **data-service:** requireAuth throws AppError with UNAUTHORIZED and NOT_APPROVED ([#69](https://github.com/auditmos/hono-on-cf/issues/69)) ([c753592](https://github.com/auditmos/hono-on-cf/commit/c7535920a028ee61a851f93238baf44d2f50b66d))
* **data-service:** validate() throws the first Zod issue as a VALIDATION AppError ([#70](https://github.com/auditmos/hono-on-cf/issues/70)) ([0a76865](https://github.com/auditmos/hono-on-cf/commit/0a76865a0752779d8b04769f88032b51fa0537fd))
* **lint:** middleware plugin names AppError; probe proves no-then-chains reports ([#69](https://github.com/auditmos/hono-on-cf/issues/69)) ([dbe807a](https://github.com/auditmos/hono-on-cf/commit/dbe807a632c2d7238c69168f47bf1cf7b898c8ff))

## [1.14.2](https://github.com/auditmos/hono-on-cf/compare/v1.14.1...v1.14.2) (2026-12-16)


### Bug Fixes

* **data-service:** route middleware errors through onErrorHandler ([e3647e3](https://github.com/auditmos/hono-on-cf/commit/e3647e3f09a5c491a6e6f02b62a0fd57d97b0cef))

## [1.14.1](https://github.com/auditmos/hono-on-cf/compare/v1.14.0...v1.14.1) (2026-11-24)


### Bug Fixes

* **data-ops:** print the error when the seed script fails ([942c4b4](https://github.com/auditmos/hono-on-cf/commit/942c4b4a76854f21ae8e48b98d8abadc796a831b))
* **lint:** make the custom biome plugins report ([7f15e61](https://github.com/auditmos/hono-on-cf/commit/7f15e61bb5bb7dadeef5a067cd256aaaca614c3b))

# [1.14.0](https://github.com/auditmos/hono-on-cf/compare/v1.13.1...v1.14.0) (2026-10-05)


### Features

* **ci:** fail the build when docs name an undeclared package ([bb8b0cd](https://github.com/auditmos/hono-on-cf/commit/bb8b0cdc06866f5c435f0b3bfda8a0fed8b57ba8))

## [1.13.1](https://github.com/auditmos/hono-on-cf/compare/v1.13.0...v1.13.1) (2026-09-29)


### Bug Fixes

* **ci:** regenerate runtime types in the weekly deps bump ([0a0d2f0](https://github.com/auditmos/hono-on-cf/commit/0a0d2f0f2390727a863514086374a7d44e4110a3))

# [1.13.0](https://github.com/auditmos/hono-on-cf/compare/v1.12.0...v1.13.0) (2026-08-08)


### Features

* **template:** prompt for a custom domain and document the deploy pipeline ([0ab42eb](https://github.com/auditmos/hono-on-cf/commit/0ab42eb2b00c7793139f7f93beb2453bb33eacb8)), closes [#54](https://github.com/auditmos/hono-on-cf/issues/54)

# [1.12.0](https://github.com/auditmos/hono-on-cf/compare/v1.11.0...v1.12.0) (2026-08-08)


### Features

* **deploy:** ship a credential-guarded deploy pipeline ([cacdd5f](https://github.com/auditmos/hono-on-cf/commit/cacdd5f64e0b15ffdf1f684daf2a58d710abcffa)), closes [#53](https://github.com/auditmos/hono-on-cf/issues/53)

# [1.11.0](https://github.com/auditmos/hono-on-cf/compare/v1.10.0...v1.11.0) (2026-08-08)


### Features

* **ci:** run checks on bot pull requests ([7108cff](https://github.com/auditmos/hono-on-cf/commit/7108cfff978d58489f993138601969554c788281)), closes [#49](https://github.com/auditmos/hono-on-cf/issues/49)

# [1.10.0](https://github.com/auditmos/hono-on-cf/compare/v1.9.0...v1.10.0) (2026-08-07)


### Features

* **ci:** fail the build when generated runtime types go stale ([95f8bdb](https://github.com/auditmos/hono-on-cf/commit/95f8bdb7362208b104b10cf8faf6b8adcab6cdfd)), closes [#52](https://github.com/auditmos/hono-on-cf/issues/52)

# [1.9.0](https://github.com/auditmos/hono-on-cf/compare/v1.8.0...v1.9.0) (2026-08-07)


### Features

* **ci:** fail the build on documentation drift ([bec9c3a](https://github.com/auditmos/hono-on-cf/commit/bec9c3ac0b31f4a213626d107a78ebf5b555dca0)), closes [#50](https://github.com/auditmos/hono-on-cf/issues/50)

# [1.8.0](https://github.com/auditmos/hono-on-cf/compare/v1.7.2...v1.8.0) (2026-08-07)


### Features

* **data-service:** adopt current Worker platform defaults ([aa0473b](https://github.com/auditmos/hono-on-cf/commit/aa0473b50ece071330425e02274bd9814de3cf8a)), closes [#48](https://github.com/auditmos/hono-on-cf/issues/48)

## [1.7.2](https://github.com/auditmos/hono-on-cf/compare/v1.7.1...v1.7.2) (2026-08-07)

## [1.7.1](https://github.com/auditmos/hono-on-cf/compare/v1.7.0...v1.7.1) (2026-07-22)


### Bug Fixes

* **data-ops:** set explicit rootDir for tsc-alias 1.9 ([dca3f42](https://github.com/auditmos/hono-on-cf/commit/dca3f428902db7234d892661f2088d64dec6f399))

# [1.7.0](https://github.com/auditmos/hono-on-cf/compare/v1.6.0...v1.7.0) (2026-05-24)


### Features

* **data-service:** set Retry-After on rate-limited 429s ([#31](https://github.com/auditmos/hono-on-cf/issues/31)) ([5805da9](https://github.com/auditmos/hono-on-cf/commit/5805da9f91d0eea5fc295f35804e1885cf28166a))

# [1.6.0](https://github.com/auditmos/hono-on-cf/compare/v1.5.11...v1.6.0) (2026-05-24)


### Features

* **data-ops:** wire auth_user ↔ auth_session relations and pass schema to initDatabase ([3ce5992](https://github.com/auditmos/hono-on-cf/commit/3ce599205b8b9f1d9dbb776b5aca7b8fd2ecb494)), closes [#30](https://github.com/auditmos/hono-on-cf/issues/30)

## [1.5.11](https://github.com/auditmos/hono-on-cf/compare/v1.5.10...v1.5.11) (2026-05-24)

## [1.5.10](https://github.com/auditmos/hono-on-cf/compare/v1.5.9...v1.5.10) (2026-05-24)


### Bug Fixes

* **data-service:** fail fast when ALLOWED_ORIGINS missing in non-dev ([7d3faa0](https://github.com/auditmos/hono-on-cf/commit/7d3faa041fab729b4cc70d6ceda3468fe7f2ab81)), closes [#26](https://github.com/auditmos/hono-on-cf/issues/26)

## [1.5.9](https://github.com/auditmos/hono-on-cf/compare/v1.5.8...v1.5.9) (2026-05-24)


### Bug Fixes

* **data-ops:** log structured JSON when database readiness probe fails ([#25](https://github.com/auditmos/hono-on-cf/issues/25)) ([5fb8761](https://github.com/auditmos/hono-on-cf/commit/5fb8761adf85ef76d8192418f00c7688f8dd4148))

## [1.5.8](https://github.com/auditmos/hono-on-cf/compare/v1.5.7...v1.5.8) (2026-05-24)


### Bug Fixes

* **data-service:** drop unwired example scaffolding ([#24](https://github.com/auditmos/hono-on-cf/issues/24)) ([4690762](https://github.com/auditmos/hono-on-cf/commit/469076284f0081a47339f754a66eb6334a4ce161))

## [1.5.7](https://github.com/auditmos/hono-on-cf/compare/v1.5.6...v1.5.7) (2026-05-24)


### Bug Fixes

* **data-ops:** URL-encode DB credentials in connection strings ([#23](https://github.com/auditmos/hono-on-cf/issues/23)) ([25c4dc1](https://github.com/auditmos/hono-on-cf/commit/25c4dc104cc1bc7e12dbbb7acdd677e47a3a080e))

## [1.5.6](https://github.com/auditmos/hono-on-cf/compare/v1.5.5...v1.5.6) (2026-05-24)


### Bug Fixes

* **data-service:** use Cloudflare RateLimit binding ([#22](https://github.com/auditmos/hono-on-cf/issues/22)) ([b499ed7](https://github.com/auditmos/hono-on-cf/commit/b499ed71b9ae5e8bed4b8452614a0f3f0ad9792c))

## [1.5.5](https://github.com/auditmos/hono-on-cf/compare/v1.5.4...v1.5.5) (2026-05-05)

## [1.5.4](https://github.com/auditmos/hono-on-cf/compare/v1.5.3...v1.5.4) (2026-04-01)


### Bug Fixes

* add Bindings type to auth-handlers Hono instance and use numeric separator in health-handlers ([b546691](https://github.com/auditmos/hono-on-cf/commit/b5466917425127dccf877aa749867a395f8c14d2))

## [1.5.3](https://github.com/auditmos/hono-on-cf/compare/v1.5.2...v1.5.3) (2026-04-01)


### Bug Fixes

* add missing .defaultNow() on auth_session and auth_account updatedAt ([ce81a3c](https://github.com/auditmos/hono-on-cf/commit/ce81a3c56ef330d122328bf244a8a2e2cdd672dc))

## [1.5.2](https://github.com/auditmos/hono-on-cf/compare/v1.5.1...v1.5.2) (2026-04-01)


### Bug Fixes

* correct hardcoded service name in readiness endpoint ([af7a8e9](https://github.com/auditmos/hono-on-cf/commit/af7a8e9b3f3606ac2c73151f8d3c356b478f1e13))

## [1.5.1](https://github.com/auditmos/hono-on-cf/compare/v1.5.0...v1.5.1) (2026-03-18)


### Bug Fixes

* **data-ops:** cap session expiresIn at 400 days to satisfy RFC 6265 cookie limit ([daac505](https://github.com/auditmos/hono-on-cf/commit/daac50508c73a1896aa3eb4db9071642584e243b))

# [1.5.0](https://github.com/auditmos/hono-on-cf/compare/v1.4.0...v1.5.0) (2026-03-18)


### Features

* **data-ops:** sign-out delegation + session no-expiry (closes [#7](https://github.com/auditmos/hono-on-cf/issues/7)) ([5c6e19e](https://github.com/auditmos/hono-on-cf/commit/5c6e19eef4e922c5b5adbc90867bd0d9e77289be))

# [1.4.0](https://github.com/auditmos/hono-on-cf/compare/v1.3.0...v1.4.0) (2026-03-18)


### Features

* **data-service:** rate limit /api/auth/* at 20 req/min per IP ([e8d5cf2](https://github.com/auditmos/hono-on-cf/commit/e8d5cf2f89d3c7eee59a635ca3ba34a52b82add8)), closes [#6](https://github.com/auditmos/hono-on-cf/issues/6)

# [1.3.0](https://github.com/auditmos/hono-on-cf/compare/v1.2.0...v1.3.0) (2026-03-18)


### Features

* **data-service:** protect GET /:id + add client handler tests ([7b98c52](https://github.com/auditmos/hono-on-cf/commit/7b98c526ae788e1a26321434cb0b953c5edaa1b9))

# [1.2.0](https://github.com/auditmos/hono-on-cf/compare/v1.1.0...v1.2.0) (2026-03-18)


### Bug Fixes

* biome formatting + use pnpm exec in hook ([c3bab50](https://github.com/auditmos/hono-on-cf/commit/c3bab50489d0f9d2c26443dcc064e07c7f6dbea8))


### Features

* **data-service:** add requireAuth middleware, remove static API_TOKEN auth ([f1a9d8b](https://github.com/auditmos/hono-on-cf/commit/f1a9d8b00b4ab85c199d76c4a753df3bf7bee08d)), closes [#4](https://github.com/auditmos/hono-on-cf/issues/4)
* **data-service:** bootstrap auth + mount auth route handler ([d8a664c](https://github.com/auditmos/hono-on-cf/commit/d8a664c8e39f9b463957894910894f43cc6c2971)), closes [#3](https://github.com/auditmos/hono-on-cf/issues/3)

# [1.1.0](https://github.com/auditmos/hono-on-cf/compare/v1.0.0...v1.1.0) (2026-03-17)


### Features

* **data-ops:** add bearer plugin + setAuth singleton guard ([139dc59](https://github.com/auditmos/hono-on-cf/commit/139dc5977eefc752a2adafeb869287084be0c899)), closes [#2](https://github.com/auditmos/hono-on-cf/issues/2)

# 1.0.0 (2026-03-17)


### Features

* convert to API-only monorepo template ([8e245b0](https://github.com/auditmos/hono-on-cf/commit/8e245b060a14eb845b11b6e4674f2b458976e312))
