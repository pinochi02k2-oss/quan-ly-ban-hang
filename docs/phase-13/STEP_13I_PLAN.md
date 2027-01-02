# What the first run of staging showed (13.I): step plan

**Status: written on 2027-01-01 and approved the same day, with the three answers of §7 as recommended.** The step itself was approved by the founder on 2027-01-01 ([PHASE_13_PLAN_PROPOSAL](PHASE_13_PLAN_PROPOSAL.md) §1 13.I, Q12). This plan says how it is built. §6 has two short changes of ADR text, which the founder sees before the merge.

**In short.** Staging may use the simulated carrier, comments, messages and AI, and nothing else that is simulated. It has to say so twice: in a setting, and in the label of its database. And the login limit counts visitors instead of the whole site, because the web tells the API who the visitor is, with a proof that only the web has.

---

## 1. How it is today

### 1.1 Simulators
- `NODE_ENV=production` means "fast and strict" and also "bind no simulator". The container images set it, so staging runs with it.
- These places ask it about simulators: `app.module.ts` (the registry, the key service), `ai.module.ts` with `BoundAiProviders`, `integrations.module.ts` (`webhookSourcesFor`), `messaging.module.ts` with `BoundMessageChannels`, `shipping.module.ts` with `BoundCarrierAdapters`, `audit.module.ts` (`anchorStoreFor`), and `AdapterRegistry.assertSafeFor`.
- The label of the database (`public.deployment_environment`, migration `0011`) is a second guard: triggers refuse simulated rows when it says `production`. The application never reads the label at its start.
- A new database has the label `development`. Nobody notices when a production database keeps it, and then the triggers refuse nothing.

### 1.2 The login limit
- `Login` allows 50 attempts in 15 minutes for each `@Ip()`. `RateLimitGuard` allows 30 MFA codes and 60 refreshes a minute for each `req.ip`.
- The web calls the API itself and does not say for whom. So every visitor has the address of the web, and all share one counter.
- **The way to staging:** visitor, CloudFront, load balancer, web, the proxy of ECS Service Connect, API. At the API the connection always comes from that proxy, so its address proves nothing.
- At the web, `X-Forwarded-For` begins with whatever the visitor sent. CloudFront adds the address of the visitor at the end, and the load balancer then adds the address of CloudFront (both documented by AWS). So on staging the visitor should be the **second entry from the end**.
- The API writes the header `X-Forwarded-For` of each request into its log.
- `MemoryRateLimiter` never forgets a counter. It is used without Redis, and also while Redis cannot be reached.

---

## 2. Part 1: staging may use the simulators

### 2.1 The setting
`APP_ENV` in `config.ts`, with two values: `staging` and `production`. Left out, everything is as today.
- It names a deployment, so it needs `NODE_ENV=production`. Anything else is an invalid configuration. So staging cannot be made loose by changing `NODE_ENV`.
- Whoever sets it gets the label of the database checked at the start. The two must be the same word.
- `production` allows nothing more than today. It is there because ADR-010 §3 names it, and because of the label that nobody checks (§1.1): a production that sets it does not start on a database with the label `development`.

### 2.2 Every pair

| `NODE_ENV` | `APP_ENV` | Label of the database | Result |
|---|---|---|---|
| `development`, `test` | not set | any (not read) | as today: every simulator |
| `production` | not set | any (not read) | as today: no simulator, and a simulated key service or anchor store is refused |
| `production` | `staging` | `staging` | starts, with simulated **carrier, comments, messages and AI**. A simulated key service or anchor store is refused |
| `production` | `staging` | `development`, `test`, `production`, or no row | **does not start** |
| `production` | `production` | `production` | starts, no simulator |
| `production` | `production` | `development`, `test`, `staging`, or no row | **does not start** |
| `development`, `test` | `staging`, `production` | any | **does not start** (invalid configuration) |
| any | any other word, or empty | any | **does not start** (invalid configuration) |

If the database cannot be reached, a process with `APP_ENV` does not start either. Today the API starts without its database and answers with errors until it is there. On staging ECS starts it again until it works.

### 2.3 One place that answers
- `shared/infrastructure/simulator-rule.ts`: the class `SimulatorRule` with one question, `allows(port)`. Nobody can make one without the check: its constructor is private, and the only way to get one reads the setting, and the label when the setting is there.
- `SharedModule` makes it once, asynchronously. Nest builds nothing that needs it before it is there. The adapters, the registry, the key service and the anchor store take the rule instead of `NODE_ENV`, so the compiler finds a place that was forgotten.
- **The API, the worker and every command that binds an adapter** start the same `AppModule`, so none of them can go around it. (`audit-verify`, `job-schedules` and the seed work on the database alone.) `npm run openapi` gives its own configuration without `APP_ENV` and still needs no database.
- The ports that staging may simulate are a list of four words in that file. `kms` and `audit-anchor` are not in it. A new port is refused until somebody adds it.
- `Redis`, the key for the data keys, the check for the superuser, HSTS, secure cookies and the page with the API documentation keep asking `NODE_ENV`.

### 2.4 On staging
- `infra/staging`: `APP_ENV=staging` for the API, the worker, the one-off and the bootstrap task (one shared list) and for the jobs host.
- The restore drill (runbook 8.4) no longer needs `NODE_ENV=development` for one task. With §2.2 that would even be refused.
- **What it does not bring:** comments from the simulated platform. They come in through `POST /webhooks/…`, and nobody outside reaches the API of staging. Comments are typed in, as today.
- The ten made-up shops of the drill have 10,000 parcels with an unknown result. Runbook §7 says that the jobs host would put them off for ever. With the simulator it asks, hears "no such order" and closes the attempts as `FAILED_RETRYABLE`, at most 50 a run for each shop. Nothing is sent. The text is corrected.
- `SimulatedMessageChannel` keeps every text that it was given, for the tests. In a process that runs for weeks that only grows, so it keeps the last 100.

---

## 3. Part 2: the limit counts visitors

### 3.1 The way of the address
1. **The web** (`lib/visitor.ts`, new) takes the entry of `X-Forwarded-For` that its own proxies vouch for: with `LSC_TRUSTED_PROXIES=2` the second from the end. What stands before it is never looked at. If the entry is missing or is no address, it passes nothing on.
2. It sends the address and the proof to the API in two headers of its own, `X-LSC-Visitor` and `X-LSC-Web-Proof`, from `forward` and from `apiRaw`. Headers with these names that come from a browser go nowhere, because the web builds its calls itself.
3. **The API** (`shared/interface/visitor-address.ts`, new) believes `X-LSC-Visitor` only together with the right proof. `RateLimitGuard` and the login ask it for the name of the counter.
4. An IPv4 address counts as it is, also when it is written as IPv6 (`::ffff:…`). An IPv6 address counts by its first 64 bits, because one household has all of them.
5. **In every other case the API counts as today,** under the same name of the counter: no secret set, no proof, a wrong one, no address, one that cannot be read. So the webhook route keeps exactly what it has.
6. Counters of visitors have a name of their own (`visitor:…`), so they can never meet one of today's.

### 3.2 The proof: a shared secret
`WEB_API_SECRET`, at least 32 characters, the same on both sides. Compared in constant time (both sides hashed first, so the length does not show either).

| Way | Why not |
|---|---|
| **A shared secret in a header** | **chosen.** Works the same everywhere, small, easy to test |
| `trust proxy` of Express, by address or number | behind Service Connect every caller has the same address, so a made-up header from any other caller would be believed |
| Trusting the network: only the web reaches the API | true on staging today. The first carrier or platform with webhooks needs a second way in, and then anybody could choose their address |
| A signature over address and time | the secret would not travel. But whoever can read this connection reads the passwords on it too, so it would protect nothing more |
| Certificates on both sides (Service Connect TLS) | the best one. Needs a private certificate authority, which costs more than the rest of staging |

Both settings of the web are needed. If one is missing or makes no sense, the web passes nothing on and writes one line into its log at the first request. If the API gets a wrong proof, it writes one warning for each start, without the values. Otherwise nobody would notice that all visitors share one counter again.

### 3.3 What is kept, and what is logged

| Where | What | How long |
|---|---|---|
| Redis | the visitor's address (IPv6: the first 64 bits) in the name of a counter | 15 minutes for logins, 60 seconds for MFA codes and refreshes |
| Memory of the API, only while Redis cannot be reached | the same | the same and at most one minute more. Today: until the process ends. Expired counters are removed from now on |
| Log of the API | nothing. `X-Forwarded-For` is taken off the list of headers that are logged | |
| Log of the web, CloudFront, load balancer | nothing: the web logs no header, and no access log is switched on | |
| Database | nothing new. An approval keeps the address of the connection, as today. That is the one of the proxy, so it says nothing about the person (§7, question 3) | |

### 3.4 Settings on staging
- `WEB_API_SECRET` goes into the existing secret of the application, and only the API and the web get it. **It has to be there before the new version is applied,** otherwise ECS cannot start the tasks. The runbook gets the lines that add one key without printing or changing the others.
- `LSC_TRUSTED_PROXIES=2` for the web.
- **The number is checked once after the release, and after each change of what stands in front of the web:** 31 wrong MFA codes within a minute, each with another made-up `X-Forwarded-For`, and then one from another network.

| What is seen | Meaning |
|---|---|
| the 31st is refused (429), the other network is not (401) | right |
| the 31st is refused, and so is the other network | too small a number, or the proof does not fit: as today |
| nothing is refused | **too large a number: visitors choose their address. Correct at once** |

---

## 4. Tests

Tests first. Those marked "no database" are run here and have to fail before the change. The others are pushed first without the change and fail on CI.

| ID | Expectation | Where |
|---|---|---|
| SIM-01 | Stays: production refuses every simulator, and the app does not boot with one | API |
| SIM-02 | Stays unchanged: the database refuses simulated rows with the label `production` | API |
| SIM-05 | Every line of the table in §2.2, for every pair: refused, or exactly these ports. A label is read only when `APP_ENV` is set. A label that cannot be read refuses | no database |
| SIM-06 | The whole application with the settings of staging on a database of its own: with the label `staging` it starts, the registry holds only the four kinds, and a shop connects a simulated carrier account; with each other label, or none, it does not start. A simulated key service or anchor store is refused with the right label too | API |
| SIM-07 | The worker with `APP_ENV=staging` and another label ends before the relay, a queue or a timer starts. Nothing in `src` makes an application without `AppModule` | API |
| SIM-08 | `infra/staging` gives `APP_ENV=staging` wherever it gives `NODE_ENV=production` to the image of the API | no database |
| RATE-05 | Two visitors have two limits, for the login, the MFA codes and the refresh. Two addresses of one IPv6 /64 have one; an IPv4 address in both spellings has one | no database, and the login with one |
| RATE-06 | An address without the proof, with a wrong one, without a secret at the API, or one that cannot be read: counted as today, in one counter with everybody else. The webhook route keeps its counter and its 12,000 | no database |
| RATE-07 | At the web: an invented `X-Forwarded-For` of any length, and invented `X-LSC-…` headers, change nothing. Too few entries, a word instead of an address, or a missing or senseless setting pass nothing on | web |
| RATE-08 | The limiter in memory forgets a counter after its window, and a running one keeps its count | no database |
| LOG-03 | No log line holds the proof, the visitor's address or `X-Forwarded-For`, neither for an accepted request nor for a refused one. A wrong proof is reported once | no database |

Also: the full suites of API and web on CI, the OpenAPI check (no route changes), and the end-to-end job.

---

## 5. Risks

1. **A guard is loosened.** That is the decision of Q12. It takes two things that lie in different hands: the setting of the task, and a label that only the administrator of the database can write. With the label `production` nothing is loosened at any setting.
2. **Somebody gives a real shop the label `staging`.** Then simulated parcels would be possible there. The plan for production has to set `APP_ENV=production`; `DEPLOYMENT_AND_OPERATIONS.md` §1 says so from now on.
3. **The label changes while a process runs.** It is read at the start only. The triggers read it with each row, so `production` takes effect at once.
4. **The number of proxies is wrong.** §3.4 has the check. Too large is the dangerous side, so the runbook says to begin with the smaller number when in doubt.
5. **A stranger with many addresses can now try more passwords in all.** Today 50 attempts are all there is, for everybody. The limit for each account (10 wrong passwords in 15 minutes) stays and is the one that protects an account. Each attempt costs the API some computing time. A limit at the edge (a WAF) belongs to the plan for production.
6. **An office behind one address shares 50 logins in 15 minutes,** as was always meant.

---

## 6. Documents, and two changes of ADR text

In the same pull request: `DEPLOYMENT_AND_OPERATIONS.md` (§1, §3, §8.1), `STAGING_RUNBOOK.md` (steps 4 to 8, "What is not covered yet"), `INTEGRATION_SPECIFICATION.md` (§3, §8), `SECURITY_AND_PRIVACY.md` (§3.1), `API_SPECIFICATION.md` (webhooks), `SYSTEM_ARCHITECTURE.md` (configuration), `TEST_STRATEGY.md`, a Task Record.

**ADR-010,** a new point 3a after the production guard:
> **Staging (Founder Decision 2027-01-01, Q12 of Phase 13).** With `APP_ENV=staging`, and only if the label of the database (`deployment_environment`) is `staging` too, the simulated carrier, comment source, messages and AI are bound although `NODE_ENV=production`. If setting and label differ, no process starts. A simulated key service and a simulated anchor store stay refused. Without `APP_ENV`, `NODE_ENV=production` refuses every simulator. This holds until a sandbox exists.

**ADR-016 §3.9, G-2:** "That holds for production and for staging." becomes "That holds for production. Staging binds the simulated one since 13.I (ADR-010 point 3a), but nobody outside reaches its webhook route."

---

## 7. Questions to the coordinating session

1. `APP_ENV=production` as a second value, and `APP_ENV` only together with `NODE_ENV=production` (§2.1). Recommended: yes to both.
2. `X-Forwarded-For` no longer in the log of the API (§3.3). Recommended: yes.
3. An approval stores the address of the connection, which has been the one of the web since there is a web. The real address could be stored from now on. Recommended: **not in this step.** It would put personal data for good into a record that nobody can change, so it is a question of privacy for the founder.

**The lines for the example environment file,** which only the founder writes (DOC-01 fails without the first two):
```text
# Which deployment this is: staging or production. Leave it out everywhere else. It needs NODE_ENV=production, and the database must carry the same label, or nothing starts. Only "staging" allows the simulated carrier, comments, messages and AI.
# APP_ENV=
# The same value for the web and the API, at least 32 characters. With it the API believes the visitor's address that the web passes on, and the login limit counts visitors. Without it all visitors count as one.
# WEB_API_SECRET=
# For the web only: how many of our own proxies in front of it add to X-Forwarded-For (staging: 2). Without it the web passes no address on.
# LSC_TRUSTED_PROXIES=
```

---

## 8. What an approval means

It allows this step on its branch, with tests on disposable databases. It does not allow a merge, a change on staging, or anything for production.
