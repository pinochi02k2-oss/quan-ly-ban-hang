# ADR-016 history appendix (not normative)

This file is the history of [ADR-016](../ADR-016-order-confirmation-post-submission-lock.md). It is **not** an ADR and decides nothing: where it differs from ADR-016, ADR-016 applies.

- Part 1 lists what was replaced, by what, and why.
- Parts 3 to 15 record the rounds held after consolidation.
- Part 16 records the changes of 2026-12-24 for 11.D and 11.E.
- Part 17 records the changes of 2026-12-29: refunds beside a second parcel, and the second order of a buyer.
- Part 18 records the changes of 2027-01-01 for 11.I: how buyer data goes.
- Part 19 records the corrections of 2027-01-01: the text brought up to date, without a new rule.
- Part 2 is the full text of ADR-016 as it stood on 2026-11-29 before consolidation: every round, every superseded passage, the original design review and all evidence. Only the relative link prefix was changed so that links still resolve from this folder.

## Part 1 — Replaced content and the reason

| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-1 | Earlier draft of D1: confirm without bumping `version` | D1 (two counters) | Founder: CONFIRMED must bump the aggregate version |
| H-2 | D1.4 first draft: the application bumps `content_version`, a guard checks it | Founder Decision R-02 (database-owned counter) | The draft contradicted itself: a line change changes no `orders` content column, so its bump would be refused |
| H-3 | D1.5 first draft: lock approved orders in export-item position order | Founder Decision R-05 (ascending `order_id`) | Possible deadlock with consolidation |
| H-4 | R-02 options A, B, C (the review suggested B) | Founder Decision R-02 and its design | The founder required the database to protect both `orders` and `order_items` |
| H-5 | "Alternatives": a trigger on `order_items` rejected for bumping the counter | R-02 design: an `order_items` trigger that only marks and touches the order; the `orders` trigger alone increments, once per transaction | The rejected form counted per row; the current form does not |
| H-6 | D2.8: DSR refused while an order is open (current behaviour kept) | Founder Decisions O-05, O-16 (partial DSR) | A request is no longer refused as a whole |
| H-7 | O-02, O-04 left to the application | Founder Decisions O-02, O-04 | Enforced by the database |
| H-8 | O-15 options (new roles through `SetMemberRoles`, a role editing API, or grants to existing roles) | Founder Decision O-15 | `SetMemberRoles` replaces the whole list and is not safe for this |
| H-9 | O-10 and the second-round design: the two permissions granted by default in the `shop_owner`/`shop_manager` templates | Founder Decision O-24 | Conflicted with deliberate assignment (O-15, O-17) |
| H-10 | O-17 design: whether to revoke on loss of eligibility left open; "enrolment" counted as 2FA | Founder Decisions O-21, O-18 | Keep the role and re-check; require a fresh TOTP per action |
| H-11 | O-24 design note: the old File B import unusable until O-20 and O-22 | Founder Decision O-30 | The import stays as a transition mechanism |
| H-12 | O-27 grantor: `shop_owner` or `shop_manager` with `members.manage` | Founder Decision O-29 (`shop_owner` only) | `shop_manager` lacks `members.manage` and gets none for this |
| H-13 | PC-3, fifth round (no operator imports; scope decision pending) | Founder Decision O-36, then O-40/O-42 | Backend block, pause, then a standing block for shops with an effective authorization |
| H-14 | Sixth round: interpretation of "tenant with an authorized operator" | Founder Decision O-42 | Definition decided |
| H-15 | Seventh-round O-39 design: per-user check over assignment, role and operator state | Founder Decisions O-40, O-42 (authorization-level) | Two accounts of one person cannot be linked |
| H-16 | RK-5 (end an assignment, import, assign again) | Founder Decision O-42 | Assignments no longer matter; see the current RK table |
| H-17 | Eighth-round O-41 design: starter differs from the approver of the effective decision | Founder Decision O-44 | Every decider counts |
| H-18 | Ninth round: scope of O-44 open (version or batch) | Founder Decision O-45 (batch) | One decision per version made the version reading empty |

## Part 3 — Eleventh round (after consolidation, 2026-11-29)

### Conflicts as listed before the decision
| # | Between | Conflict or unclear reading |
|---|---|---|
| X-1 | D2 consequences ("permission rows … with role grants"), OPEN-5, T-1 **vs** the founder instruction that no current user gets a new permission, and O-15 | O-15 creates dedicated roles for two permissions only. No way is decided for an existing tenant to obtain `orders.change_request.approve` or the manual-confirm permission without granting current users |
| X-2 | R-05 ("every flow that locks several orders" by ascending `order_id`) **vs** the design (O-12) | Comment processing locks orders in comment order and relies on the livestream lock |
| X-3 | O-36 ("when PC-1 … PC-5 are met") **vs** the content of PC-4 and PC-5 | PC-4 is about testing and PC-5 about switching R-13 on; neither can be a condition of one import |
| X-4 | O-40 ("any operator" holding a delegation) **vs** O-42 and the design | The design counts every active, unexpired authorization, also with no operator assigned and also future-dated |
| X-5 | OPEN-3 (a status change back goes through the exception process) **vs** D2.6 and OPEN-7 | The only request kinds are `CHANGE` and `CANCEL_AFTER_SUBMISSION`, designed for after submission. No path is designed for CONFIRMED → DRAFT before submission (see T-2) |
| X-6 | R-13 MR2 (a use case for MANUAL_RECONCILIATION) **vs** the O-13 and O-11 designs | The design also lets `ResolveCarrierOutcome` resolve UNKNOWN_NEEDS_RECONCILIATION and MANUAL_SUBMITTING rows; no decision names these two |
| X-7 | O-16 (never refused as a whole because of open orders) **vs** tests LCK-13 and DSR-02 | LCK-13 says DSR-02 still passes, but DSR-02 asserts the `OPEN_ORDERS` refusal. LCK-16 says DSR-02 is adjusted. Tests were left unchanged |
| X-8 | O-33 and O-35 (assignment history is not erased) **vs** the design | A revocation deletes the `tenant_member_roles` row; the history survives only in the audit chain. Confirm that this satisfies the decision |
| X-9 | O-29, O-31 (and O-27): "only `shop_owner` may grant or revoke" **vs** O-33, O-35, O-38 | A member may revoke their own dedicated role. The design treats this as the intended exception; the grant decisions do not name it |

### Founder's wording (Vietnamese, as given)
Choices: X-1: A, X-2: A, X-3: A, X-4: A, X-5: A, X-6: B, X-7: A, X-8: A, X-9: A.

> 1. X-5: Phase 11 không có quy trình đảo trạng thái CONFIRMED về DRAFT. Đơn chưa gửi hãng chỉ được sửa nội dung theo quy trình duyệt lại hoặc hủy. Hãy điều chỉnh cách hiểu OPEN-3 để thống nhất với quyết định này, không tự bổ sung loại yêu cầu thứ ba.
> 2. X-6: UNKNOWN chỉ được truy vấn trạng thái hãng, không được gửi lại. Nếu không xác minh được kết quả thì phải chuyển sang MANUAL_RECONCILIATION. ResolveCarrierOutcome chỉ được sử dụng khi trạng thái là MANUAL_RECONCILIATION hoặc MANUAL_SUBMITTING, theo đúng điều kiện và phân quyền đã được quyết định.
> 3. X-8: Audit chain được dùng làm nơi lưu lịch sử phân công và thu hồi vai trò. Sự kiện phải ghi đầy đủ vai trò, thành viên, người thực hiện, hành động cấp/thu hồi, lý do và thời điểm. Không được xóa hoặc làm mất lịch sử audit.

The option texts that "A" and "B" refer to are those proposed to the founder with the conflict list; their content is the Founder Decision table in ADR-016 §2.

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-19 | D1.9: "A status change back is a change request (D2)" and the reading T-2 of OPEN-3 | X-5 | No way back to DRAFT in Phase 11 |
| H-20 | R-05 design: comment processing locks in comment order | X-2 | The statement import does not hold the livestream lock |
| H-21 | O-13 design: reconciliation requests and resolution for UNKNOWN rows | X-6 | UNKNOWN is only queried |
| H-22 | D2 consequences: new permissions "with role grants" | X-1 | No current user gets a permission |
| H-23 | O-35, O-38 design: self-revocation takes only the role code | X-8 | Every event records a reason |
| H-24 | LCK-13 "DSR-02/03 still pass"; DSR-02 as the only expected behaviour | X-7 | O-16 removes the refusal |

## Part 4 — Twelfth round (2026-11-29)

### Conflicts Y-1 … Y-4 as listed before the decision
| # | Between | Conflict or open reading |
|---|---|---|
| Y-1 | X-6 ("UNKNOWN is never resent; unverifiable → MANUAL_RECONCILIATION") **vs** today's rule, code and test SHP-01 | A lookup that answers ABSENT turns UNKNOWN into FAILED_RETRYABLE, and the row is then resent on the same client code. Is ABSENT a verified result that allows this (O-09 asks whether ABSENT proves absence), or must it also go to MANUAL_RECONCILIATION? |
| Y-2 | X-6 **vs** SHP-01 | While the lookup is unavailable the row stays UNKNOWN today and is looked up again; SHP-01 asserts it. When does "cannot be verified" apply: at the first failed lookup, or after a number of attempts or a time? This ADR earlier listed SHP-01 as unchanged |
| Y-3 | X-8 (actor and reason on assignment history) **vs** `SetMemberRoles` | Does the rule cover only the dedicated roles, or every role change? `membership.roles_changed` records no reason today |
| Y-4 | X-1 ("as in O-15") **vs** the unset rules of the two new roles | O-15 creates roles; their grantor, eligibility, self-revocation, step-up, new-tenant and operator rules came from other decisions about other roles and are not extended by assumption. Role and permission names are open |

### Founder's wording (Vietnamese, as given)
> * Y-1: ABSENT chỉ được chuyển sang FAILED_RETRYABLE khi có bằng chứng đủ tin cậy rằng hãng chưa tiếp nhận yêu cầu. Phải xác minh đúng hãng, tài khoản và mã đơn gửi; kết quả phải rõ ràng, không mơ hồ và không có nguy cơ nhầm hoặc tái sử dụng mã. Nếu không đáp ứng thì chuyển MANUAL_RECONCILIATION, tuyệt đối không tự gửi lại.
> * Y-2: Lần truy vấn thất bại đầu tiên giữ UNKNOWN và tiếp tục truy vấn theo lịch retry. Trong trạng thái UNKNOWN tuyệt đối không gửi lại. Nếu quá ngưỡng vận hành mà vẫn không xác minh được thì chuyển MANUAL_RECONCILIATION. Chưa chốt số lần thử, khoảng thời gian hay lịch retry; phải đề xuất và kiểm thử riêng trước khi triển khai. Không tự chuyển FAILED_FINAL chỉ vì hết số lần thử.
> * Y-3: Yêu cầu ghi lý do áp dụng cho mọi thay đổi vai trò, không chỉ vai trò chuyên biệt. Audit phải có thành viên bị tác động, người thực hiện, vai trò trước/sau, hành động, lý do và thời điểm.
> * Y-4: Tạo hai vai trò chuyên biệt, không tự động cấp cho tenant hiện tại hoặc tenant mới. Chỉ shop_owner được cấp hoặc thu hồi cho người khác; không tự cấp cho mình. Người nhận phải là thành viên cùng tenant và đáp ứng điều kiện nghiệp vụ của quyền tương ứng. Thành viên được tự thu hồi vai trò của chính mình khi có phiên đăng nhập hợp lệ; phải ghi audit. Không cấp cho operator, không cho operator sử dụng và không đưa vào delegable_scopes. Phải xác định phân tách nhiệm vụ trước khi cho phép thực hiện nghiệp vụ.

Added notes of the same message:
> 1. Với Y-1, không được biến mọi phản hồi ABSENT thành bằng chứng cho phép gửi lại. Cần ghi rõ tiêu chí bằng chứng và trường hợp kết quả không đủ chắc chắn.
> 2. Với Y-2, không tự đặt số lần thử hoặc thời hạn rồi coi đó là quyết định của tôi. Hãy ghi rõ các thông số này còn cần thiết kế và kiểm chứng.
> 3. Với Y-4, đây là quyết định bổ sung cho hai vai trò ở X-1. Không được tự suy rộng thành quyền mới cho các vai trò khác.
> 4. Nếu cơ chế tự thu hồi ở Y-4 được áp dụng cho hai vai trò mới, phải ghi rõ đây là phạm vi được quyết định bổ sung, không âm thầm thay đổi phạm vi O-33/O-35.
> 5. Không được tự sửa hành vi hiện tại trong code hoặc test thực thi. Chỉ cập nhật tài liệu và mô tả mục tiêu kiểm thử; SHP-01 hiện tại phải được ghi nhận trung thực là đang kiểm tra hành vi hiện tại, không phải bằng chứng rằng thiết kế mới đã được triển khai.

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-25 | UNKNOWN section after X-6: ABSENT and lookup-outage cases left open | Y-1, Y-2 | Decided |
| H-26 | X-1 roles: grantor, recipient, self-revocation, new tenants, operators left open | Y-4 | Decided for these two roles only |
| H-27 | X-8 audit fields, scope for ordinary roles left open | Y-3 | Every role change; roles before and after added |
| H-28 | ROL-04: "for other roles its behaviour and audit are unchanged" | Y-3 | A reason is now required on every role change |

## Part 5 — Thirteenth round (2026-11-29)

### Conflicts Z-1 … Z-6 as listed before the decision
| # | Between | Conflict or open reading |
|---|---|---|
| Z-1 | R-12 design (before FAILED_FINAL: ABSENT → FAILED_FINAL; lookup unavailable → MANUAL_RECONCILIATION at once) **vs** Y-1 and Y-2 | Do the Y-1 evidence criteria and the Y-2 retries also apply to the lookup made before FAILED_FINAL? The Founder Decision R-12 says absence that cannot be verified leads to MANUAL_RECONCILIATION, without saying after how many tries |
| Z-2 | Y-3 ("every role change") **vs** system writes | Provisioning, the seed and migrations create role rows with no acting user (a new tenant's owner role, role renames). Do they need a reason and actor, and which? |
| Z-3 | Y-4 **vs** what is defined | The recipient's "business conditions" and the separation of duties of manual confirmation are defined nowhere; for change approval only requester ≠ approver exists. By Y-4's gate, manual confirmation cannot be built yet, while OPEN-2 keeps it |
| Z-4 | Y-4 self-revocation ("valid session") **vs** O-38 | O-38 admits the restricted token for the O-33 roles only. Holders of the change-approval role without TOTP get a restricted token: may they revoke with it? Not extended by assumption |
| Z-5 | Y-4 (only `shop_owner` grants, never to self) **vs** OPEN-2, OPEN-5, D2 | In a shop with one owner and no other eligible member, nobody can confirm manually or approve a change request, so a shipped order cannot be changed at all |
| Z-6 | Y-1 ("no risk of reusing the code") **vs** the retry rule | A retry deliberately resends with the same client code (the idempotency key). Is that excluded from "reuse", and does a retried code still satisfy E-5? |

### Founder's wording (Vietnamese, as given)
Choices: Z-1: A, Z-2: A, Z-3: A, Z-4: A, Z-5: A, Z-6: A.

> 1. Z-1: Áp dụng thống nhất Y-1/Y-2 cho cả các lượt truy vấn trước FAILED_FINAL theo R-12. Lỗi truy vấn giữ UNKNOWN và tiếp tục truy vấn theo lịch retry. Chỉ được xác định ABSENT khi đáp ứng đầy đủ E-1 đến E-5. Không xác minh được thì chuyển MANUAL_RECONCILIATION. Không được dùng FAILED_FINAL để bỏ qua nguyên tắc chống gửi trùng hoặc dùng số lần thử làm bằng chứng ABSENT.
> 2. Z-2: Mọi thay đổi vai trò do hệ thống tạo đều phải có audit reason bằng mã cố định và actor là system principal riêng. Không giả mạo user_id hoặc gán cho một người dùng không thực hiện thao tác. Phải truy vết được sự kiện mở tenant, seed hoặc migration tương ứng.
> 3. Z-3:
>    * Vai trò xác nhận thủ công: người nhận phải là thành viên cùng tenant có orders.manage. Không yêu cầu phân tách nhiệm vụ bổ sung giữa người tạo/sửa đơn và người xác nhận thủ công.
>    * Vai trò duyệt yêu cầu thay đổi: người duyệt phải khác người yêu cầu và chỉ người có vai trò shop_owner hoặc shop_manager mới đủ điều kiện nhận.
>    * Không tự động cấp vai trò cho shop_owner hoặc shop_manager.
>    * Quyết định không yêu cầu phân tách nhiệm vụ bổ sung cho xác nhận thủ công không làm thay đổi phân tách nhiệm vụ của duyệt lô xuất hoặc gửi hãng.
> 4. Z-4: Thành viên được tự thu hồi hai vai trò mới ngay cả khi chưa bật TOTP, theo đúng phạm vi O-38. Chỉ được thu hồi vai trò của chính mình; không được cấp vai trò, thu hồi vai trò người khác hoặc thực hiện nghiệp vụ đặc quyền khác. Ghi audit và tuân thủ khóa đồng bộ.
> 5. Z-5: Chấp nhận giới hạn shop chỉ có một người không thể tự duyệt yêu cầu thay đổi. Không có ngoại lệ hoặc cơ chế tự cấp/tự duyệt trong Phase 11. Nếu cần quy trình hỗ trợ đặc biệt, phải có ADR riêng và quyết định mới.
> 6. Z-6: Retry cùng một yêu cầu vận chuyển phải giữ nguyên mã đơn và định danh yêu cầu. Tái sử dụng mã được hiểu là dùng mã đã thuộc về dòng hoặc đơn khác. Trước khi retry, mọi lần gửi trước đó có khả năng đã được hãng tiếp nhận đều phải có bằng chứng ABSENT đáp ứng E-1 đến E-5. Chỉ cần còn một lần gửi trước chưa xác minh được hoặc UNKNOWN thì không được retry.

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-29 | R-12 design: an unavailable lookup before FAILED_FINAL moves to MANUAL_RECONCILIATION at once | Z-1 | One lookup rule; retries first |
| H-30 | Y-4 section: recipient conditions and separation of duties open; operations gated | Z-3 | Defined |
| H-31 | Statement that SHP-02 stays unchanged | Z-6 | The retry gate differs from today's 5xx retry (W-1) |

## Part 6 — Fourteenth round (2026-11-29)

### Conflicts W-1 … W-4 as listed before the decision
| # | Between | Conflict or open reading |
|---|---|---|
| W-1 | Z-6 (no retry while an earlier send may have been accepted and is unverified) **vs** today's rule, code and test SHP-02 | A retryable 5xx makes the row FAILED_RETRYABLE and it is resent without any lookup. This ADR earlier listed SHP-02 as unchanged. Should a 5xx become UNKNOWN and be looked up first, and which other "retryable" failures prove non-receipt? |
| W-2 | Z-1 ("ABSENT only when E-1 … E-5 are met") **vs** R-13 MR2 and the O-11 design | A person resolving a case records CONFIRMED_ABSENT with their own evidence. Must it meet E-1 … E-5? E-4 cannot be met for a portal upload or an unverified carrier, so such orders could never be released |
| W-3 | Z-5 (names change approval) **vs** OPEN-2 (manual confirmation is kept) | With no self-grant, a one-person shop cannot get the manual-confirmation role either, although Z-3 asks no separation for it. Is that accepted as part of the same limit? |
| W-4 | Z-3 (recipient conditions) **vs** later loss of the condition | A member who loses `orders.manage`, `shop_owner` or `shop_manager` after the grant: is eligibility re-checked at each action, as O-21 and O-37 do for other roles? Not extended by assumption |

### Founder's wording (Vietnamese, as given)
Choices: W-1: A, W-2: B, W-3: A, W-4: A.

> 1. W-1:
>    * Lỗi 5xx chuyển UNKNOWN, phải tra cứu trước khi retry.
>    * Chỉ được retry ngay khi adapter chứng minh lỗi đó xảy ra trước khi yêu cầu có thể đến hãng, hoặc hãng từ chối rõ ràng và ngữ nghĩa từ chối đã được xác minh.
>    * Mỗi adapter phải khai báo danh sách lỗi đủ điều kiện retry ngay và có test tương ứng.
>    * SHP-02 hiện tại chỉ mô tả hành vi cũ; khi triển khai phải sửa test để phản ánh quy tắc mới.
>    * Không được suy luận rằng mọi lỗi retryable đều chứng minh hãng chưa nhận đơn.
> 2. W-2:
>    * Mọi quyết định xác định ABSENT, dù do hệ thống hay con người thực hiện, đều phải đáp ứng đầy đủ E-1 đến E-5.
>    * TOTP, người xử lý độc lập, lý do và audit là điều kiện bổ sung, không thay thế E-1 đến E-5.
>    * Không tạo tiêu chuẩn ABSENT riêng thấp hơn cho người xử lý đối soát.
>    * Nếu bằng chứng từ cổng hãng hoặc xác nhận thủ công chưa đủ E-1 đến E-5, giữ MANUAL_RECONCILIATION và không mở khóa retry.
>    * Không tự mở rộng quyền của người xử lý đối soát.
> 3. W-3:
>    * Chấp nhận shop một người không thể nhận vai trò xác nhận thủ công nếu không có người khác đủ điều kiện cấp vai trò.
>    * Không cho chủ shop tự cấp vai trò này cho chính mình.
>    * Không tự tạo ngoại lệ cho OPEN-2 hoặc các quyết định SoD trước đó.
>    * Giữ khả năng xác nhận đơn qua quy trình duyệt lô xuất hiện có.
> 4. W-4:
>    * Kiểm tra điều kiện nền và quyền hiệu lực tại mỗi lần thực hiện nghiệp vụ, không chỉ tại thời điểm cấp vai trò.
>    * Nếu không còn đủ điều kiện, từ chối thao tác và ghi audit.
>    * Không tự động thu hồi vai trò chỉ vì người đó tạm thời mất điều kiện nền.
>    * Khi điều kiện được khôi phục, việc cho phép thao tác phải dựa trên kiểm tra quyền hiện tại; không cần cấp lại vai trò nếu vai trò vẫn còn hiệu lực.

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-32 | Retry design: which failures prove non-receipt left to the adapter contract | W-1 | A declared, tested list per adapter; 5xx goes to UNKNOWN |
| H-33 | R-10 design: a FAILED_RETRYABLE row may still carry an uncertain earlier attempt | W-1 | FAILED_RETRYABLE only after proven non-receipt |
| H-34 | O-11 design: a File B row missing from the result file can be resolved to FAILED_FINAL | W-2 | E-1 and E-4 cannot be met for such a row |

## Part 7 — Fifteenth round (2026-11-29)

### Open reading V-1 as listed before the decision
| # | Between | Reading to confirm |
|---|---|---|
| V-1 | W-2 ("stays MANUAL_RECONCILIATION") **vs** the O-11 design | A File B row is in MANUAL_SUBMITTING. With insufficient evidence, does it stay MANUAL_SUBMITTING or move to MANUAL_RECONCILIATION? Either way nothing is unlocked; the status shown and the rules attached to it differ |

### Conflict C-1 as reported before editing
The T-9 conditions ("no adapter is assumed to support cancellation; each is verified before the operation is allowed") could be read against OPEN-6 (cancellation recorded in LSC, done by staff on the carrier portal, no carrier API assumed). No document was changed until the founder answered: "Giữ OPEN-6". The option chosen read: Phase 11 cancels by hand on the carrier portal; "the carrier confirms success" is stored evidence with three outcomes (succeeded, failed/refused, UNKNOWN); the adapter verification applies only to a later automated cancel.

### Founder's wording (Vietnamese, as given)
> * V-1: A
> * T-1: A
> * T-9: A, với điều kiện bổ sung bên dưới.
> * T-11: A, với điều kiện bổ sung bên dưới.
>
> **V-1**
> * Dòng File B thiếu bằng chứng giữ MANUAL_SUBMITTING.
> * Kết quả File B nhập sau vẫn được xử lý theo quy trình tương ứng.
> * Không được coi việc thiếu kết quả là ABSENT, không mở khóa retry.
> * Tiêu chuẩn W-2 và E-1 đến E-5 vẫn giữ nguyên.
> * Không tự chuyển trạng thái chỉ vì chờ lâu; mọi quy tắc chuyển trạng thái khác phải được quyết định riêng.
>
> **T-1**
> * orders.confirm không phải quyền đặc quyền và không bắt buộc TOTP chỉ vì quyền này.
> * Vai trò order_confirmer không được mặc nhiên có quyền gửi hãng.
> * order_change_approver phải tuân thủ phân tách nhiệm vụ đã quyết định tại X-1 và Z-3.
> * orders.change_request.approve vẫn là quyền đặc quyền theo OPEN-5.
> * Không tự động cấp hai vai trò này cho bất kỳ thành viên hoặc tenant nào.
>
> **T-9**
> * Chọn A: đơn chỉ được chuyển CANCELLED sau khi yêu cầu hủy được duyệt và hãng xác nhận hủy thành công.
> * Phải phân biệt kết quả hủy hãng: thành công, từ chối/thất bại và UNKNOWN.
> * UNKNOWN không được xem là hủy thành công; phải tra cứu/đối soát.
> * Không được hoàn tiền theo cách khiến khách đã nhận tiền hoàn trong khi hãng vẫn đang tiếp tục giao hàng. Trình tự chính xác giữa xác nhận hủy hãng và hoàn tiền phải được mô tả rõ.
> * Nếu hãng không hỗ trợ hủy hoặc từ chối hủy, yêu cầu hủy kết thúc thất bại; đơn không chuyển CANCELLED. Hoàn hàng nằm ngoài Phase 11.
> * Lô hàng chỉ chuyển CANCELLED sau khi xác nhận hủy hãng thành công; dòng gửi hãng giữ nguyên SUCCEEDED để bảo toàn lịch sử.
> * Không giả định mọi adapter đều hỗ trợ hủy. Phải kiểm chứng khả năng của từng adapter trước khi cho phép thao tác.
>
> **T-11**
> * Chọn A: tạo yêu cầu CHANGE làm hồ sơ ngoại lệ; đơn đã gửi giữ nguyên, món hàng bổ sung được tạo thành đơn mới.
> * Đơn mới phải có liên kết truy vết với đơn gốc, phiên live và mục hàng chờ nguồn.
> * Đơn mới là một đơn độc lập, phải đi qua quy trình duyệt và gửi hãng riêng; không tự động được duyệt hoặc gửi.
> * Không sửa trực tiếp đơn gốc đã gửi hãng.
> * Phải đánh giá và ghi rõ công việc cần bổ sung trong 11.F nếu luồng hiện tại chưa hỗ trợ tạo đơn mới từ mục hàng chờ.

The separation of duties named in T-1 as "X-1 and Z-3" is recorded in Z-3 and OPEN-5; X-1 sets none.

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-35 | D2.6: cancellation marks the order CANCELLED once the portal cancellation is recorded (detail open, T-9) | T-9, C-1 | Sequence and outcomes decided |
| H-36 | D2.7: after submission a review item "goes through a change request" (content open, T-11) | T-11 | Exception record plus a new order |
| H-37 | T-1 names and privilege level open | T-1 | Decided |

## Part 8 — Sixteenth round (2026-11-29)

### Readings U-1 … U-3 as listed before the decision
| # | Between | Reading to confirm |
|---|---|---|
| U-1 | T-9 (no refund while the carrier still delivers; describe the order) **vs** the D2.5 design | The proposed sequence blocks recording a refund while a cancel request is pending or UNKNOWN, then records the refund after confirmation and cancels the order last |
| U-2 | T-1 ("not granted automatically to any member or tenant") **vs** the design recorded under X-1 and Y-4 | The design creates the two roles, with no members, in every tenant (the O-15 pattern). Confirm that "granted to a tenant" does not forbid creating the empty roles |
| U-3 | T-9 (the shipment becomes CANCELLED after confirmed success) **vs** the shipment state machine | CANCELLED is allowed only from CREATED or PICKUP_PENDING. Proposed: after pickup the cancellation is treated as failed, since returns are outside Phase 11; the alternative widens the state machine |

### Founder's wording (Vietnamese, as given)
> Tôi xác nhận đồng ý cả ba đề xuất: U-1, U-2 và U-3, với cách diễn giải cụ thể sau:
>
> U-1 — Đồng ý. Trình tự hủy:
> 1. Duyệt yêu cầu hủy.
> 2. Nhân viên thực hiện hủy trên cổng hãng theo OPEN-6.
> 3. Chỉ khi có bằng chứng hãng xác nhận hủy thành công, lô hàng mới chuyển `CANCELLED`.
> 4. Sau đó mới ghi nhận và xác minh hoàn tiền.
> 5. Đơn chuyển `CANCELLED` sau khi hoàn tất hoàn tiền.
>
> Trong lúc yêu cầu hủy đang chờ hoặc `UNKNOWN`, LSC phải chặn ghi nhận hoàn tiền thuộc quy trình hủy. Lưu ý: LSC không thể ngăn giao dịch chuyển tiền bên ngoài hệ thống.
>
> U-2 — Đồng ý. Tạo sẵn hai vai trò tại mọi tenant, nhưng không tự động gán cho bất kỳ thành viên nào. Chỉ cấp khi có người đủ điều kiện thực hiện việc phân quyền theo quyết định đã ghi.
>
> U-3 — Đồng ý. Nếu hãng xác nhận hủy sau khi đã lấy hàng, coi là không thể hủy trong Phase 11:
> * Không chuyển lô hàng sang `CANCELLED`.
> * Không hoàn tiền theo luồng hủy này.
> * Không chuyển đơn sang `CANCELLED`.
> * Ghi nhận kết quả và bằng chứng; xử lý hoàn hàng nằm ngoài Phase 11.

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-38 | Proposed refund block: every refund of the order refused while pending or UNKNOWN | U-1 ("a refund belonging to the cancellation"); reading U-4 | The founder's wording is narrower; recorded as given |
| H-39 | Success confirmed after pickup had no valid shipment transition | U-3 | Counts as not possible |

## Part 9 — U-4 (2026-11-29)

### Reading U-4 as listed before the decision
| # | Between | Reading to confirm |
|---|---|---|
| U-4 | U-1 ("refuse a refund belonging to the cancellation") **vs** the T-9 sentence (no refund that leaves the customer refunded while the carrier still delivers) | A refund record does not say today why it was made. Is every refund of that order refused while the request is pending or UNKNOWN (proposed: a narrower rule could be bypassed by recording it as something else), or only refunds marked as part of the cancellation? A refund recorded before the request, still unverified, is also to be covered |

### Founder's answer (as given)
> Chặn mọi khoản

It answers the question "U-4: chặn mọi khoản hoàn tiền của đơn trong lúc chờ hủy?".

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-40 | U-1 wording: only a refund belonging to the cancellation is refused | U-4: every refund of the order | A refund record carries no reason, so a narrower rule could be bypassed |

## Part 10 — U-5 (2026-11-29)

### Reading U-5 as listed before the decision
| # | Between | Reading to confirm |
|---|---|---|
| U-5 | U-4 ("every refund is refused") **vs** a refund already recorded before the cancel request | Such a refund is PENDING and could be verified while the carrier is still delivering. Options: refuse its verification until the request ends (proposed), or refuse to open the cancel request while one exists |

### Founder's answer (as given)
> Chặn xác minh

It answers the question "U-5: chặn xác minh khoản hoàn ghi trước yêu cầu hủy?". The option was described as blocking the verification "until the request ends". ADR-016 reads that as: until the shipment is CANCELLED or the request fails, because U-1 requires the refund to be verified before the order becomes CANCELLED.

## Part 11 — O-06, O-07 and retry: N-1 … N-3 (2026-11-29)

### Founder's wording (as given)
> **1. O-06 — Đồng ý có điều kiện**
> Chọn phương án dòng đầu mục chính sách cho mỗi cặp (shop, khóa chính sách), thay vì advisory lock.
> Chấp nhận các nguyên tắc:
> * Dòng đầu mục tồn tại kể cả khi chưa có bản duyệt.
> * Duyệt, gửi và kích hoạt phải khóa cùng dòng đầu mục.
> * Đọc bản `ACTIVE` bằng câu lệnh riêng sau khi khóa.
> * Nếu từng có bản duyệt nhưng không còn bản `ACTIVE`, phải báo lỗi; không âm thầm dùng mặc định.
>
> Chưa chốt thứ tự khóa batch → version → policy → order. Cần chứng minh thứ tự thống nhất giữa tất cả luồng, bao gồm ghi audit, rollback và các giao dịch cạnh tranh. Không chấp nhận tình trạng kích hoạt chính sách chờ khóa vô hạn.
>
> **2. O-07 — Đồng ý có điều kiện**
> Chọn `carrier_batch_results` làm nguồn xác định các dòng gửi hãng còn hiệu lực và gắn ngoại lệ với dòng kết quả, không bắt buộc có `shipment_id`.
> Chấp nhận:
> * So sánh COD hiện tại với `cod_sent` và `cod_accepted`.
> * Xử lý qua outbox khi có thanh toán, kích hoạt chính sách và thay đổi trạng thái.
> * Có lượt quét định kỳ để bù sự kiện bị chết.
> * Chỉ chống trùng giữa các ngoại lệ đang mở; ngoại lệ đã xử lý phải có thể được mở lại nếu vấn đề tái xuất hiện.
>
> Về trường hợp chuyển sang “cần rà soát thanh toán” nhưng COD không đổi: tôi chọn không tự động mở ngoại lệ COD chỉ vì trạng thái rà soát thay đổi. Tuy nhiên, phải ghi nhận sự kiện và đánh giá riêng rủi ro thanh toán; không được coi COD không đổi là bằng chứng rằng đơn an toàn để tiếp tục giao.
>
> **3. Retry — Chưa chốt toàn bộ thông số**
> Tôi đồng ý hướng thiết kế lưu lịch tra cứu trên dòng kết quả, có job định kỳ và lease để tránh nhiều worker xử lý cùng một dòng.
> Tạm chọn lịch tra cứu `UNKNOWN`:
> * 30 giây, 2 phút, 10 phút, 30 phút, 1 giờ.
> * Sau đó mỗi giờ.
> * Ngưỡng 24 giờ để chuyển sang `MANUAL_RECONCILIATION`, không dựa vào số lần thử.
>
> Nhưng cần thêm điều kiện:
> * Mốc 24 giờ tính từ `uncertain_at` bất biến của lần đầu tiên có kết quả không xác định, không được đặt lại khi retry.
> * Khi đã `MANUAL_RECONCILIATION`, không tự gửi lại.
> * Không dùng lỗi tra cứu làm bằng chứng `ABSENT`.
> * Không tự chuyển `UNKNOWN` thành `FAILED_FINAL`.
> * Job phải có lease hết hạn và cơ chế thu hồi lease khi worker chết.
> * Đợt dispatch không được chờ lịch tra cứu 24 giờ; phải kết thúc với trạng thái chờ đối soát thích hợp, sau đó cập nhật khi có kết quả.
>
> Ba lần gửi lại sau lỗi W-1 (30 giây, 2 phút, 10 phút): chưa chốt. Chỉ áp dụng khi adapter chứng minh lỗi thuộc danh sách được phép gửi lại ngay; phải làm rõ ba lần này là ba lần thử lại hay tổng cộng ba lần gửi. Không được tự động retry khi có khả năng hãng đã nhận yêu cầu.

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-41 | O-06 mechanism open: "lock all rows of the key, or a per-key head row" | N-1: head row | Decided with conditions |
| H-42 | CNF-23: "a transient miss retries or errors" | An approved history with no `ACTIVE` version raises an error | N-1 |
| H-43 | O-07: open whether policy-driven exceptions are opened in the activation transaction or through the outbox | N-2: outbox plus periodic sweep | Decided with conditions |
| H-44 | "Retry parameters (not decided)" | N-3: provisional lookup schedule and threshold; immediate retries still open | Partial decision |
| H-45 | "No question is waiting for the founder" | Readings NR-1 … NR-6 | Raised while recording N-1 … N-3 |

## Part 12 — NR-1 … NR-6 and MT-1 (2026-11-29)

### Readings as listed before the decision
| # | Between | Reading to confirm |
|---|---|---|
| NR-1 | N-3 schedule | Are 30 s … 1 h the waits between one lookup and the next, or times counted from `uncertain_at`? |
| NR-2 | N-3 (24 h from the first `uncertain_at`) **vs** a later uncertain send of the same row, after an ABSENT and a resend | If that happens past 24 h, the row moves to MANUAL_RECONCILIATION almost at once. Y-2 keeps UNKNOWN after the first failed lookup: is one lookup enough? |
| NR-3 | N-2 (reopen when the problem reappears) **vs** the periodic sweep | A difference that persists after resolution (for example corrected on the carrier portal while LSC's `cod_accepted` is unchanged) would be reopened at every sweep. Does "reappears" require the values to have changed or matched in between? |
| NR-4 | N-3 (the round ends awaiting reconciliation) **vs** the version states | Today a round ends SUBMITTED or PARTIALLY_SUBMITTED. Is a new state wanted, or PARTIALLY_SUBMITTED with the row status? |
| NR-5 | N-1 ("submission locks the head row") | Does it include the start of a manual File B submission (MANUAL_SUBMITTING)? |
| NR-6 | N-1 (lock order not decided) **vs** D1.5, R-10 and R-05 text | D1.5 places the policy lock before the order locks and R-10 lists no policy lock. Read both as proposals until the proof exists? |

MT-1 was raised in a read-only analysis given in conversation: V-1 (a result file imported later is still processed) against O-40 (nobody imports while an authorization is effective).

### Founder's wording (as given)
> **NR-1**
> * Lịch tra cứu tính từ `uncertain_at`.
> * Nếu lỡ nhiều mốc do gián đoạn, chỉ thực hiện một lần tra cứu bù.
> * Sau đó lập lịch cho mốc tương lai tiếp theo.
>
> **NR-2**
> * Giữ nguyên ngưỡng 24 giờ tính từ `uncertain_at` ban đầu.
> * Sau một lần gửi mới, phải có ít nhất một lần tra cứu kết quả của lần gửi mới trước khi áp dụng ngưỡng 24 giờ.
> * Không tự đặt giới hạn hai lần lỗi tra cứu.
> * Tiếp tục tuân thủ Y-2 và Z-1.
> * Số lần tra cứu không bao giờ thay thế bằng chứng ABSENT theo Y-1.
>
> **NR-3**
> * Lưu COD nhân viên khai báo/quan sát trên cổng hãng thành dữ liệu riêng.
> * Không ghi đè `cod_sent` hoặc `cod_accepted`.
> * Không coi khai báo của nhân viên là xác nhận chấp nhận của hãng.
> * Điều kiện xác minh để đóng ngoại lệ vẫn cần được thiết kế; không tự quyết thêm.
>
> **NR-4**
> * Không thêm trạng thái phiên bản mới.
> * Trạng thái đợt được xác định từ kết quả từng dòng dispatch.
> * Phải phân biệt rõ UNKNOWN với chưa gửi.
> * Chi tiết ánh xạ mọi trạng thái, đặc biệt trường hợp tất cả dòng UNKNOWN và kết quả đến muộn, vẫn cần thiết kế.
>
> **NR-5**
> * Khi bắt đầu gửi File B, phải khóa policy head và các đơn liên quan, sau đó kiểm tra lại tính hợp lệ/tính mới của dữ liệu.
> * Nếu dữ liệu đơn đã thay đổi thì từ chối bắt đầu.
> * Khóa chỉ được giữ đến khi giao dịch bắt đầu commit.
> * Không giữ khóa trong lúc tải file hoặc thao tác trên cổng hãng.
> * Giữ nguyên các yêu cầu step-up và SoD đã chốt.
>
> **NR-6**
> * D1.5 và thứ tự khóa trong R-10 chỉ là giả thuyết kỹ thuật.
> * Không đánh dấu an toàn hoặc đã chứng minh.
> * Chỉ được xác nhận sau khi có phân tích và kiểm thử chứng minh.
>
> **MT-1**
> * O-40 chặn nhập kết quả File B khi shop có bất kỳ ủy quyền `shipments.dispatch` nào đang hiệu lực.
> * Áp dụng cả khi File B được bắt đầu trước thời điểm có ủy quyền.
> * Khi ủy quyền hết hiệu lực hoặc bị thu hồi, chỉ được nhập tiếp nếu mọi điều kiện kiểm tra khác đều đạt.
> * Không tự động hủy, đánh FAILED hoặc gửi lại các dòng `MANUAL_SUBMITTING` bị chặn.
> * Cần thể hiện cảnh báo vận hành cho các dòng đang chờ do O-40.

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-46 | "Readings NR-1 … NR-6 wait for the founder" | Decisions NR-1 … NR-6 | Decided |
| H-47 | ONE-62: "What counts as reappearing waits for NR-3" | Closing verification and reappearance not designed (OD-4) | NR-3 leaves it to design |
| H-48 | ONE-64: schedule base open (NR-1) | Counted from `uncertain_at`, one catch-up lookup | NR-1 |
| H-49 | ONE-68: "an awaiting-reconciliation state (NR-4); a later result updates the row, the round and the version" | No new version status; round state from dispatch rows | NR-4 |

## Part 13 — OD-7 (2026-11-29)

### OD-7 as listed before the decision
| # | From | Open point |
|---|---|---|
| OD-7 | MT-1, V-1 | **Possible conflict, not resolved.** The import also requires a current, effective version in an importable status. By code reading, an APPROVED version can be marked STALE or superseded after a File B start, and the start's version status is not defined. A later result file could then never be imported, against V-1 |

### Options presented in conversation (read-only analysis)
| Option | Content | Main drawback |
|---|---|---|
| A (recommended) | Separate completion path for `MANUAL_SUBMITTING` rows, independent of the current version | A success is recorded while the approval is invalidated |
| B | Freeze the version while a placeholder row is live | One stuck row freezes the batch; hides staleness (APR-09) |
| C | Only move the version to SUBMITTING at the start | Regeneration still changes the current version |
| D | Accept the loss and use `ResolveCarrierOutcome` | Needs V-1 to be amended |

Conditions presented with A: update only the existing placeholder of that version and never create a row; still require permission, step-up if already decided for the operation, O-36, O-40 and MT-1, channel FILE_B, order reference match, unused waybill; lines without a placeholder keep today's checks (EXP-12); do not change a STALE or SUPERSEDED version and restore no approval; audit that the result arrived with the approval invalidated and run the post-submission COD check. No step-up is decided for the import, so ADR-016 adds none.

### Founder's answer (as given)
> Chọn A

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-50 | OD-7 listed as a possible conflict, not resolved | Option A | Decided |

## Part 14 — Acceptance condition changed (2026-11-29)
The founder chose that ADR-016 is accepted at the level of its design, and that "tests pass in CI" is a gate at the end of Phase 11. This does not accept the ADR.

Replaced in ADR-016 §9:
> They must pass in CI before this ADR is accepted.

Replaced in `PHASE_11_PLAN.md`, Order of work, step 1:
> Acceptance still needs: the immediate-retry decision, counsel input for O-26 and T-10, a proven design for O-06, O-07, the lock order (NR-6) and the lookup schedule.

The "Verification" section in Part 2 keeps the earlier wording as history.

## Part 15 — Retry count and OD-1 … OD-6, OD-8 (2026-11-29)
The founder chose between options worded by the drafter. ADR-016 stays Proposed.

### Founder's answers (as given)
Each question was worded by the drafter; the answer is the founder's choice, quoted. The wording of the decision in ADR-016 §2 is the drafter's English rendering.

| ID | Question put | Founder's answer |
|---|---|---|
| RT-1 | "Retry tức thời: tối đa 3 lần gửi lại (30 giây, 2 phút, 10 phút), tạm thời?" | "3 lần gửi lại" |
| OD-1 | "OD-1: giữ UNKNOWN thêm một lượt theo lịch rồi mới chuyển đối soát tay?" | "Thêm một lượt" |
| OD-2 | "OD-2: lần tra cứu đầu của lần gửi lại đặt sau 30 giây, rồi theo lịch cũ?" | "Sau 30 giây" |
| OD-3 | "OD-3: giữ nguyên Y-1, ABSENT thiếu bằng chứng chuyển đối soát tay ngay?" | "Giữ nguyên Y-1" |
| OD-4, closing and reopening | "OD-4: đóng ngoại lệ COD bằng người xác nhận kèm bằng chứng, mở lại chỉ khi giá trị đổi?" | "Đồng ý" |
| OD-4, portal COD | "OD-4: COD khai trên cổng lệch thì mở ngoại lệ, khớp thì không bao giờ đóng?" | "Chỉ mở, không đóng" |
| OD-5, unknown rows | "OD-5: còn dòng UNKNOWN thì lượt gửi chưa kết thúc là đã gửi hết?" | "Đồng ý" |
| OD-5, no success | "OD-5: không dòng nào thành công, còn dòng chưa rõ, thì ghi PARTIALLY_SUBMITTED?" | "PARTIALLY_SUBMITTED" |
| OD-5, late results | "OD-5: cho phép PARTIALLY_SUBMITTED chuyển sang SUBMITTED khi mọi dòng thành công?" | "Cho phép chuyển" |
| OD-6, policy-only change | "OD-6: COD đổi chỉ vì chính sách cũng tính là dữ liệu đã đổi khi bắt đầu File B?" | "Có tính" |
| OD-6, refusal code | "OD-6: từ chối bằng mã có sẵn STALE_VERSION?" | "Dùng STALE_VERSION" |
| OD-8 | "OD-8: cảnh báo gửi cho shop_owner và shop_manager, kết thúc khi dòng được xử lý?" The accompanying text set out content, recipients, trigger and end, and stated that agreeing meant all four | "Đồng ý" |

### Proposed by the drafter or left open, not decided
- Whether a row stays FAILED_RETRYABLE after the third resend, and never becomes FAILED_FINAL by count (proposed).
- Redesigning the outbox limit `MAX_TRIES` so that it adds no send (proposed).
- Which permission closes a COD exception (open).
- For OD-5, that only the system makes the PARTIALLY_SUBMITTED → SUBMITTED change, with a version event and audit (proposed).
- The lock modes of OD-6 (open). The drafter suggested leaving them to design and proof; the founder gave no separate answer to that suggestion.

### Replaced text of ADR-016, as it was:

> | Decide the count of immediate retries, and the points OD-1 … OD-6 and OD-8 left open by NR-1 … NR-6 and MT-1 (the lookup schedule is chosen provisionally, N-3) | §6, §3.3 |

> How an exception is verified before closing, and whether that value takes part in the comparison, are open (OD-4).

> Y-2 and Z-1 apply and there is no two-error limit (NR-2; OD-1, OD-2).

> The mapping and late results are open (OD-5).

> so for a carrier without a verified E-4 the schedule in effect covers lookup errors only (OD-3).

> **Retry parameters (partly decided).**

> The count and intervals of immediate retries are **not** decided: 30 s, 2 min, 10 min were proposed, and whether three means retries or total sends is open.

> After the authorization ends, the import still has to pass every other check (OD-8).

> Lock modes, the refusal code and the position of these locks are open (OD-6; NR-6).

> What they leave open is OD-1, OD-2 and OD-4 … OD-6 in §6; the proof asked by NR-6 stays due.

> | OD-1 | NR-2, Y-2, Z-1 | The lookup after a new send fails and 24 hours have passed. Y-2 and Z-1 keep UNKNOWN on a first failed lookup and continue; NR-2 allows the threshold once one lookup of the send was made. The moment of the move is not decided |

> | OD-2 | NR-1, NR-2 | Slots count from `uncertain_at`, so after a late resend they are hourly. When the first lookup of the new send happens is not decided |

> | OD-3 | Y-1, N-3 | An ABSENT without sufficient evidence goes to MANUAL_RECONCILIATION at the first lookup, also inside a carrier's visibility delay. Recorded as a consequence; Y-1 is unchanged |

> | OD-4 | NR-3, N-2 | Verification needed to close an exception; what counts as a problem reappearing; how a persisting difference is kept from reopening at every sweep; whether the portal COD takes part in the comparison (N-2 names `cod_sent` and `cod_accepted`) |

> | OD-5 | NR-4 | Mapping of row results to the round, all rows UNKNOWN, late results. Today the database allows no PARTIALLY_SUBMITTED → SUBMITTED step, and the dispatch completion counts UNKNOWN in `notSubmitted` (code reading) |

> | OD-6 | NR-5 | Whether a COD change caused only by a policy counts as changed data; lock modes; refusal code |

> | OD-8 | MT-1 | Content, recipients, trigger and end of the operational warning |

### Later wording edits (same day)
The decisions did not change. Replaced text of ADR-016, as it was:

> | The count of immediate retries and OD-1 … OD-6 and OD-8 are decided (the lock modes of OD-6 stay open for design). The retry count and the lookup schedule are provisional | §2, §3.3 |

> ### Open after NR-1 … NR-6 and MT-1 (no founder decision)

> - **Not part of this choice:** direct writes to `carrier_result_import_rows`, and the concurrency of the late completion path (OD-7) with grant and revoke.

## Part 16 — Changes for 11.D and 11.E (2026-12-24)
The other amendments of December 2026 stand in ADR-016 beside the clauses that they change. This one replaced design text in place, so the old text is kept here.

### Question put and the founder's answer (as given)
The question was worded by the drafter: "Anh đồng ý cả chín đề xuất cho bước 11.D và 11.E?" The message with it listed the nine points:

> *Bước 11.D: duyệt bảng thì đơn tự được xác nhận*
> 1. Sửa mười chỗ trong bản thiết kế ADR-016, vì cách cũ chạy thử bị kẹt.
> 2. Dùng kiểu khoá dữ liệu nhẹ hơn khi hỏi lại mã 6 số.
> 3. Ghi nhật ký sau cùng trong mỗi thao tác, để hai thao tác cùng lúc không chặn nhau.
> 4. Đơn không có sản phẩm nào thì không duyệt được nữa.
> 5. Chốt danh sách 30 điểm để thử ngắt giữa chừng.
>
> *Bước 11.E: đổi hoặc huỷ đơn đã gửi hãng phải có người thứ hai duyệt*
>
> 6. Sửa mười lăm chỗ trong ADR-016.
> 7. Yêu cầu đổi đơn không thêm hàng được; khách muốn thêm thì tạo đơn mới.
> 8. Đơn còn yêu cầu chưa xong thì chưa xoá được dữ liệu khách. Với huỷ đơn là đến khi hoàn tiền xong.
> 9. Khi chính hãng báo hàng đã hoàn về hoặc đã huỷ, một người vẫn tự huỷ được đơn trong LSC.

It also said what they cost: a shop with one person cannot confirm an order by hand, and nobody there can decide a request about a sent order, except in the case of point 9; and by point 9, whoever cancels a parcel on the carrier's portal can end the order without a second person.

The founder's answer:
> Đồng ý cả chín

### Replaced content
F-1 to F-5 are the faults named in the [proof of 11.D](../../phase-12/STEP_11D_PROOF.md), §2.1.

| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-51 | R-02: a trigger on the lines marks the order and updates it | The line notes its transaction, the order counts when `version` goes up; no trigger writes to `orders` (11.D-A1) | The second update of a row checks its foreign keys again and deadlocks with consolidation (F-1); every new order with lines was refused (F-2) |
| H-52 | O-02: a deferred check on the order, with `version_tx` | A deferred check on the changed lines (11.D-A2) | It passed when it could not read the order (F-4) |
| H-53 | R-01: no other statement changes `orders` | The key rotation is a path of its own, with `orders_reseal_address` (11.D-A3) | The rotation was refused (F-3) |
| H-54 | R-02 point 6 and R-06: an older build "fails closed" | What each build compares, and that the two never run side by side (11.D-A4) | A snapshot of the older build can stay valid. What is sent is still exactly what was approved |
| H-55 | D1.5: the decision is written first, then the policies and the orders are locked, the orders with `FOR UPDATE` | Policy heads, approval request and orders are locked before the decision is written, the orders with `FOR NO KEY UPDATE` (11.D-A5) | What was read before the lock was not protected; `FOR UPDATE` deadlocks with the import of carrier results (F-5) |
| H-56 | D1.6: `order.confirmed` of an approval starts a recheck | No recheck (11.D-A5) | 2,250 approved orders would mean 2,250 rechecks of the livestream |
| H-57 | R-09, R-10 and N-1: the policy versions are locked; position, modes and bound open | The head rows are locked; all three points are closed (11.D-A6, 11.D-A7) | The proof |
| H-58 | §3.4: the step-up locks the person with `FOR UPDATE` | `FOR NO KEY UPDATE` (11.D-A10) | With the old lock, one person who does two things at the same moment can cause a deadlock: approving a batch and a step-up, or approving a policy and starting a File B (91 of 287 forced runs, none with the new lock) |
| H-59 | D2.4 and D2.6 without the cases of 11.E | 11.E-B1, B5, B7, B10 to B12 and B14 | The text had no answer for them |
| H-60 | "Returns are outside Phase 11", without an exception | One exception for a parcel without tracking (11.E-B6) | The carrier never reports the end of such a parcel |

### Replaced text of ADR-016, as it was: 11.D

> The lock modes of OD-6 stay open for design.

> - N-1 is unchanged; the lock order stays undecided.

> - NR-5: OD-6 decides that a policy-only COD change counts and names the refusal; the lock modes stay open.
> - NR-6 is unchanged.

> - Later bumps diverge only by status changes.

> 5. **Confirmation inside `DecideApproval`, atomic.**
>    - In the decision transaction, after the batch and version locks and after the decision and `approval_items` are written, the policy versions read by the decision are locked (Founder Decision R-09, mechanism O-06), then each APPROVED order is locked (`SELECT … FOR UPDATE`, by ascending `order_id`, Founder Decision R-05) and checked:
>      - `content_version` must equal the frozen `order_version`;
>      - the order rebuilt from live data under the lock (`buildOrder`) must have the frozen `itemHash`, so content and money are both unchanged (Founder Decision R-07);
>      - the status must be DRAFT or CONFIRMED.
>    - The order is then updated through `updateOrder` with its current aggregate `version`: `status = 'CONFIRMED'`, `version + 1`, `content_version` unchanged.
>    - Already-CONFIRMED orders are left as they are. That makes the step idempotent; it is the manual-confirmation case, OPEN-2.
>    - Any failed check refuses the whole decision as `STALE_VERSION`; the transaction rolls back, so there is no decision, no item outcome and no confirmation.
>    - This is stronger than today: a concurrent edit that commits after V-5 can no longer slip under an approval. The conditional update waits on the row lock and then sees the new `content_version`.
>    - The lock order is batch → version → orders (hypothesis, not proven: NR-6). No existing path takes an order lock and then a batch or version lock (survey of `MarkStaleVersions`, `ApprovalLifecycle`, `SubmitApprovedItem`, payment and order use cases). Among orders the lock order is ascending `order_id`, as in consolidation (R-05). Concurrency tests must prove the absence of deadlock (CNF-10, CNF-14, CNF-17).
> 6. **Event.** The approval path emits `order.confirmed` with `{ orderId, version, decisionId, source: 'approval' }`. The recheck it triggers finds `content_hash` unchanged and leaves the version alone (`MarkStaleVersions` is idempotent). One audit record `order.confirmed` per order carries `decisionId`.

> | `CommentProcessor.orderLine` (`comment-processor.ts:92–93`) | new line | yes, `ensureLiveDraft` | +1 | +1 |

> No other `UPDATE orders`, `UPDATE order_items` or `INSERT INTO order_items` exists in `apps/` or `packages/` (search of the whole repository), and no trigger on `orders` or `order_items` exists today (migrations 0001–0038). Address validation writes only `address_validation_logs`.

> #### `content_version` owned by the database (R-02)
> 1. **Columns.**
>    - `orders.content_version int NOT NULL` (backfilled from `version`).
>    - `orders.content_tx xid8`: the transaction that last bumped it; NULL after the backfill.
> 2. **The application never writes either column.**
>    - `lsc_app` loses `UPDATE` on both: the table-wide `GRANT UPDATE ON orders` (`0014_orders.sql:101`) becomes a column list without them.
>    - The `orders` trigger also overwrites any value a statement supplies. So no build, old or new, can set them.
> 3. **Trigger on `orders`** (`BEFORE UPDATE`, row level):
>    - `changed` is true when one of the T-6 content columns differs, or when the `order_items` trigger marked this order in this transaction (point 4).
>    - If `changed` and `OLD.content_tx` is not the current transaction: `content_version = OLD + 1` and `content_tx = pg_current_xact_id()`.
>    - In every other case both columns keep their old values.
>    - When a content column of `orders` changes, it also refuses the statement unless `NEW.version > OLD.version`. Today's `updateOrder` always bumps `version`, so the old build passes this check. The erasure statement must bump `version` (R-03).
> 4. **Trigger on `order_items`** (`AFTER INSERT OR UPDATE`, row level; `lsc_app` has no `DELETE`, `0014_orders.sql:101`):
>    - **When it fires:** only when a content column changes: `variant_id`, `sku`, `product_name`, `quantity`, `unit_price`, `line_discount`, `status`. It refuses a change of `order_id`.
>    - **What it does:** it marks the order (a transaction-local setting) and runs `UPDATE orders SET updated_at = updated_at WHERE tenant_id = … AND id = … AND content_tx IS DISTINCT FROM pg_current_xact_id()`.
>    - **Effect:** the first line change of the transaction bumps the order once; later ones find `content_tx` already current and update nothing.
> 5. **No double count.**
>    - Only the `orders` trigger computes the increment, and `content_tx` limits it to one per order per transaction, whatever mix of order and line changes the transaction makes.
>    - `bumpVersion` keeps bumping `version` only.
>    - Expected result: `content_version` grows by exactly 1 for every transaction that changed content (CV-11).
> 6. **Old build after an application rollback.** Its writes go through the same triggers, so content cannot change without `content_version` moving. Its snapshots freeze `version`, which differs from `content_version`, so they fail closed (R-06; CV-12).
> 7. **Locks and deadlocks.**
>    - The `order_items` trigger needs the order row in `FOR NO KEY UPDATE` mode. Every item writer of today already holds `FOR UPDATE` on the order (R-04), so it takes no new lock.
>    - The foreign-key `KEY SHARE` taken by an item insert does not conflict with `NO KEY UPDATE`. That is different from the `KEY SHARE` then `FOR UPDATE` pattern that deadlocked in LOAD-01.
>    - A writer that did not lock the order first would take the order lock after its item row lock. That is safe for one order, but not across several (O-04).

> - **What the `orders` trigger records.** Besides `content_tx` (R-02), the trigger sets `version_tx = pg_current_xact_id()` whenever `NEW.version > OLD.version`. `version_tx` is a new column the application cannot write.
> - **The check.** A deferred constraint trigger (`CREATE CONSTRAINT TRIGGER … AFTER UPDATE ON orders DEFERRABLE INITIALLY DEFERRED`) fires for rows whose `content_tx` is the current transaction. At commit it re-reads the row and raises unless `version_tx = content_tx`.
> - **Result:** every transaction that changed order content, lines included, must also have bumped `version`, or it cannot commit.

> 2. Nobody holds it. The writer acquires it, so the order is locked before the item row is written and before the R-02 trigger updates the order.

> The R-02 `order_items` trigger alone (`UPDATE orders`) would also wait in case 3. With this trigger placed before it, the R-02 trigger always finds the lock already held.

> - Rule: a transaction that locks several orders locks them by ascending `order_id`, after the livestream, batch and version locks it needs, in that order.

> - A previous API build on the new schema keeps working and fails closed (CV-09).

> - `DecideApproval` locks the approved orders (R-05) and the policy rows (R-09).

> - `DecideApproval` and the submission transaction lock the policy versions they read. Activation then waits for them, and they wait for an activation in progress.

> **Head row (N-1; design incomplete, unproven):**

> - NR-6: the orders written in D1.5 and in the R-10 list are hypotheses, neither safe nor proven; the R-10 decision itself is unchanged.
> - Open: the position of this lock relative to the batch, version, result-row and order locks and to audit writes; the lock modes; how the wait of an activation is bounded, including when readers keep arriving. The position written in D1.5 and the R-10 lock order are not settled until this is proven (CNF-29, CNF-30).

> - **Lock order of the submission transaction** (amended 2026-12-11, 11.B.10; the earlier hypothesis put the carrier result row first):
>   1. the order `FOR SHARE` (`SubmissionGate.lockOrderShared`, taken as soon as the approval facts name the order);
>   2. the carrier result row (`forExportItem … FOR UPDATE`);
>   3. `stillFresh`;
>   4. the REQUESTING insert, then commit.
>   - **Why the order comes first:** it is the rank of Round 27 (orders by id, then carrier rows by id), which the File B start and the resolution already follow. A submission that took the carrier row first and the order second would invert that order against them.

> Lock modes and the position of these locks: a global rank order (challenge row, `users` row, tenant role lock shared or exclusive, `tenant_members`, batch row, policy head, orders by id, carrier rows by id, audit lock last) was set in `docs/phase-11/O22_STEP_UP_DESIGN.md` Round 27 BP by Claude under the founder's delegation; the proof stays due (OD-6; NR-6; STP-08).

> The counts and the issuing of challenges are serialised by a `SELECT … FOR UPDATE` on the acting user's own `users` row.

> - `orders.content_version`, `content_tx`, `version_tx`, the backfill and the triggers of §3.1;

> - new 409 answers on order edits and on review resolution;

> - **Operations:** a shipped order is fixed only through change requests, which must ship together with the lock. A MANUAL consolidation after submission no longer re-offers shipped orders.

> ### Points opened by NR-1 … NR-6 and MT-1 (decided later, §2; the lock modes of OD-6 stay open)

> | OD-6 | NR-5 | **Decided except the lock modes** (§2). |

> OD-1, OD-2 and OD-4 … OD-6 are decided (§2), except the lock modes of OD-6; the proof asked by NR-6 stays due.

> | O-06 | Decided with conditions (N-1); design incomplete, unproven |

### Replaced text of ADR-016, as it was: 11.E

> - The refusal is `409 ORDER_LOCKED_AFTER_SUBMISSION`.

>      - `proposed`;
>      - `status`: REQUESTED → APPROVED | REJECTED → APPLIED | FAILED;

> - `carrier_portal_outcome` and `carrier_portal_recorded_by/at` (OPEN-6).

> - **Unknown outcome.** A request is refused with `409 CARRIER_OUTCOME_UNKNOWN` while the order's live row is REQUESTING or UNKNOWN_NEEDS_RECONCILIATION.

> - **Returns** are outside Phase 11.

> - `order_change_requests`;

## Part 17 — Refunds beside a second parcel, and the second order of a buyer (2026-12-29)

### Question put and the founder's answer (as given)
The question was worded by the drafter and shown in a dialog where more than one answer could be ticked: "Còn bốn đề xuất cho bước kế tiếp: khách đặt thêm khi đơn đầu đã gửi hãng thì LSC tạo đơn thứ hai. Anh đồng ý những điều nào? (Em đề xuất cả bốn.)"

| | Choice | The words beside it |
|---|---|---|
| 1 | Bản ghi đơn giản | Ngày 29/11 anh chọn dùng yêu cầu CHANGE làm hồ sơ, loại này giờ cần người thứ hai duyệt. Thay bằng bản ghi ai tạo, lúc nào, vì sao. Đơn thứ hai vẫn phải được duyệt trước khi gửi hãng. Có sửa lời ADR-016. |
| 2 | Cả khi đơn đầu đã huỷ | Khách đặt thêm sau khi đơn của phiên live đã bị huỷ thì cũng tạo được đơn mới. Hiện chỉ có thể bỏ qua bình luận đó. Có sửa lời ADR-016. |
| 3 | Màn hình bình luận chờ | Thêm một bước làm màn hình xử lý các bình luận đang chờ người xem. Web chưa có, nên shop chưa dùng được tính năng này. |
| 4 | Chặn hoàn tiền sớm | Khi đang huỷ một đơn đã gửi: chưa cho hoàn tiền nếu đơn còn bị tạm giữ, hoặc còn một kiện khác của đơn đang đi. Có sửa lời ADR-016. |

The founder ticked all four. Points 1, 2 and 4 change the ADR; point 3 adds a step to Phase 12.

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-61 | T-11: a `CHANGE` request, with an approver, records that goods were added after the sending | A simple record that nobody approves (§3.3) | Such a request now takes a second person. The new order needs an approval of its own before it is sent, so this person would protect nothing, and a shop with one person could never open a second order |
| H-62 | T-11 speaks only of an order that was sent | Also after a cancelled order (§3.3) | Such a comment could only be dismissed |
| H-63 | "A defined target for later comments", left open | The newest order of the buyer that takes them (§3.3) | A technical choice for 11.F, which the question above does not name: with more than one order the comments need a target |
| H-64 | U-1, U-4, U-5: refunds wait for the parcel that counts and for nothing else | They also wait for an open hold and for another parcel that moves (11.E-B16) | The buyer could have the money back while a second parcel brought the goods |

### Replaced text of ADR-016, as it was

> - A `CHANGE` request records the exception (requester, approver, reason, before, after, times, result). It does not modify the shipped order.

> a defined target for later comments of that customer, which today also reach the locked order;

## Part 18 — Buyer data: the design of 11.I (2027-01-01)

### Question put and the founder's answer (as given)
The [Phase 12 report](../../phase-12/PHASE_12_REPORT.md) §8 asked seven questions, four of them for the acceptance of the phase. The founder got these four in Vietnamese too, with the ten questions of the [design](../../phase-12/STEP_11I_DESIGN.md) §1 as a table, and with the sentence that the English text counts if the two differ. The question was worded by the drafter: "Anh đồng ý cả bốn câu nghiệm thu Phase 12 không?" The fourth one is the design of 11.I. About this ADR it said:

> **Bốn chỗ sửa chữ trong ADR-016** đi kèm khi anh đồng ý:
> - **C-1:** xoá ngay **mọi** địa chỉ của người mua, kể cả địa chỉ đang dùng cho đơn còn mở (đơn đã có bản sao riêng).
> - **C-2:** đơn hết bị khoá vì vận chuyển khi chắc chắn không còn gì ở đơn vị vận chuyển. Sau đó dữ liệu được giữ với lý do "phải lưu", tới ngày của nó.
> - **C-3:** bản sao giữ lại của đơn còn mở gồm cả ghi chú giao hàng.
> - **C-4:** trong đơn, ba ô tên, điện thoại, địa chỉ được để trống, không thay bằng dấu.

The founder answered: **"1, 2, 3, 4 đồng ý"**.

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-65 | O-16: only addresses that no open order uses are erased at once | All addresses (11.I-C1) | The order has its own copy, and an address that was kept could never be erased later |
| H-66 | O-05: `CARRIER_LOCKED` as long as the order has a live carrier row | As long as something of the order can be at the carrier; then `RETENTION_REQUIRED` (11.I-C2) | The row stays for ever, so the reason would never have ended |
| H-67 | O-16: the kept copy of an open order is recipient, phone, address line and codes | The delivery note too (11.I-C3) | The carrier prints it on the parcel |
| H-68 | D2.8: "Erasure pseudonymises", for everything | The profile gets markers; the three fields of an order are emptied (11.I-C4) | Decision 4 of 2026-12-04 |

### Replaced text of ADR-016, as it was

> - `CARRIER_LOCKED`: the order has a live carrier row;
> - `RETENTION_REQUIRED`: the data is needed for reconciliation or proof of transaction (orders with payments, shipments or COD remittances), until the retention period of 11.I ends.

> - addresses not used by an open order;

> - `OPEN_ORDER`: the open order's delivery snapshot (recipient, phone, address line, codes) and the data its money needs.

> The retention, anonymisation and erasure policy (OPEN-8) is a design deliverable with counsel input (T-10). Erasure pseudonymises; it never deletes money, payments or the audit chain.

## Part 19 — The text brought up to date (2027-01-01)

### Question put and the founder's answer (as given)
The [Phase 12 report](../../phase-12/PHASE_12_REPORT.md) §8 asked seven questions. Questions 1 to 4 were answered at the acceptance (Part 18). Questions 5 to 7 were put later the same day, in Vietnamese. Question 6 says in the report: "**Correct ADR-016** where it is out of date (§7.2), text only (yes / no). *Recommended: yes.* The founder sees the text before it is merged." Its §7.2 names what is out of date: "that nothing of it is built; that proofs are due which have been made (NR-6, N-1, T-3); how confirming by hand was before (T-1 in its §6); which deadlocks are open; the states in its §8."

The question was worded by the drafter: "Anh đồng ý cả ba câu 5, 6, 7 của báo cáo Phase 12 không?", with this sentence about this ADR: "Câu 6: sửa những chỗ ADR-016 đã cũ. Việc này chỉ sửa chữ, và anh xem trước khi gộp."

The founder answered: **"Đồng ý cả ba"**.

### Replaced content
| # | Replaced | Replaced by | Reason |
|---|---|---|---|
| H-69 | Statements that nothing is built or proven (status, header, §1 to §5) | What is built and tested, and since when; the overview is §3.12 | Phases 11 and 12 built it |
| H-70 | Proofs with the real code that were still due (NR-6, N-1, N-2, T-3, OD-6, STP-08, OPR-15) | The day on which the tests passed, or what is still missing | They were made between 2026-12-10 and 2026-12-25 |
| H-71 | "Today" for confirming by hand, `SetMemberRoles`, the import of carrier results, the erasure and the check after the sending | How it is since the change | The code changed |
| H-72 | DL-1, DL-2, CONS-1 and REC-1 as open findings | Closed, except for CONS-1e and a part of CONS-1b, which LO-3 of ADR-023 will end | Pull requests 140 to 142, and LO-1 |
| H-73 | The statuses of §8 | Statuses of 2027-01-01 | "No status means tested" was no longer true |
| H-74 | §9: 242 tests, none written | 311 rows with their state | As H-73 |

Some passages only got an addition, marked *Current effect* or *State on 2027-01-01*; their old words still stand there.

### Replaced text of ADR-016, as it was

**Status**

> **Accepted means the design is fixed; every mechanism marked "mechanism unproven" or "Open: proof" stays unproven until its tests pass, and nothing is implemented by the acceptance**

**Header**

> - Nothing in this ADR is implemented. Phase 11 implementation has not started.
> - **Nothing here is proven.** Every mechanism is a proposal until its tests pass. No point is marked verified.

**Header, contents**

> - Contents: 1 what you are asked to decide ·

**§1, heading**

> ## 1. What the founder is asked to do before accepting

**§2, *Current effect* of Y-2**

> A proposal and tests are still needed before this is built.

**§2, *Current effect* of N-3**

> The count, intervals, schedule and threshold still need a proposal and tests before they are built.

**§2, *Current effect* of N-1**

> They count as proven only when CNF-26 … CNF-30 pass.

**§2, *Current effect* of NR-3**

> closing, reopening and the use of the portal value. Nothing is built.

**§2, *Current effect* of NR-4**

> **OD-5** has since decided it; the migration it needs is not written.

**§2, *Current effect* of NR-6**

> It is confirmed only when the tests pass with the real code.

**§2, RT-1 and OD-1 … OD-8**

> English rendering of the founder's choices between options worded by the drafter. Nothing here is implemented or proven.

**§2, *Current effect* of OD-5**

> OD-5 needs a migration: today the database allows no PARTIALLY_SUBMITTED → SUBMITTED step.

**§3, first sentence**

> All design text below is a **proposal, unproven**. D1.x

**§3.1, D1.5**

> It passed with a prototype on 2026-12-23, together with LO-2 of ADR-023. Concurrency tests with the real code must still prove the absence of deadlock (NR-6; CNF-10, CNF-14, CNF-17).

> Until LO-1 is built, a deadlock of today (a comment of a new buyer against a change by staff) can end an approval as well.

**§3.1, R-01**

> Confirmed by code inspection on 2026-11-29, not by tests. CV-07 keeps this table.

**§3.1, R-01, table**

> | Path | Writes | Order lock first | `version` today | `content_version` (proposed) |

> | new: confirmation in `DecideApproval` (D1.5) |

> | new: applying a change request (D2.6) |

> | **DSR erasure** (`pg-privacy.repository.ts:162`) | `ship_address_enc`, `ship_phone_hmac` | **no** | **not bumped** | see §3.8 |

**§3.1, O-04**

> - **OPEN until proven** by CV-19, CNF-21 and CNF-22.

**§3.2, criteria**

> **Founder criteria for O-06 and O-07 (both still OPEN):**

>   - Design pending; tests CNF-19 and CNF-23.

>   - Design pending; tests CNF-20 and ONE-25.

**§3.2, R-09**

> Today's check covers only orders with a shipment (O-07).

**§3.2, head row**

> **Head row (N-1; design completed 2026-12-24, 11.D-A6; unproven until its tests pass):**

> It is confirmed when CNF-19, CNF-23 and CNF-26 … CNF-30 pass with the real code.

**§3.2, check after the sending**

> **Post-submission check (N-2; design incomplete, unproven):**

> - Today, found by reading the code, not by a test: the `policy.activated` handler (`worker.ts`) refreshes open-order summaries and marks versions STALE but never calls `CheckPostSubmissionChange`, so a policy change opens no exception even for an order with a shipment. An exception is deduplicated by `COD:<live value>`, resolved ones included (`pg-shipment.repository.ts`, `tracking.ts`), so a value that comes back is ignored.

> The sweep interval is not decided.

> Closing, reopening and the use of the portal value are decided (OD-4).

**§3.2, R-10**

> (comes with 11.D);

**§3.3, lookup schedule**

> **Lookup schedule (N-3; provisional, unproven).**

> it may become SUBMITTED when every row has SUCCEEDED, which needs a migration (OD-5).

> - Not decided: lease length, job interval.

**§3.3, evidence for ABSENT**

> No real carrier has a verified declaration today, and whether the simulator may carry one is part of the design.

**§3.3, retry parameters**

> The lookup schedule and threshold of UNKNOWN are chosen provisionally (N-3) and still need tests before implementation. Immediate retries: at most three resends, at 30 s, 2 min and 10 min (RT-1). Today a dispatch item is retried by the outbox with backoff up to `MAX_TRIES = 5` (`dispatch.ts:15, 125–126`) and then recorded as not submitted while the row stays UNKNOWN; a later "retry failed" dispatch looks it up again. That number is existing code, **not** a founder decision.

**§3.3, after the ABSENT rules**

> **Today's behaviour differs.** The code and tests SHP-01 and SHP-02 resend after any ABSENT answer, resend a retryable 5xx without a lookup, and have no threshold. Both describe the old behaviour; neither is evidence that this design exists. SHP-02 is changed when Phase 11 is implemented. `INTEGRATION_SPECIFICATION` is updated in the same change.

**§3.3, O-11**

> - **Constraints to change.** `CHECK (source = 'API' OR status = 'SUCCEEDED')` (`0030:12`) becomes `source = 'API' OR status IN ('SUCCEEDED', 'MANUAL_SUBMITTING', 'FAILED_FINAL')`. The status list (`0027:16`) gains `MANUAL_SUBMITTING`.

> The warning is described in OD-8.

> - **Late result (OD-7, design unproven):**

> At implementation `EXCEL_EXPORT_SPECIFICATION` §7 (EXP-12) is updated: the item was approved when the placeholder was written. To be reviewed: a file already recorded with no match cannot be imported again (`FILE_ALREADY_IMPORTED`), and whether the web interface can open an old version for import.

**§3.3, R-14**

> That is acceptable at the current size (3 rows). Measure it on the restore-drill copy (ONE-06).

**§3.4, first sentence**

> This is the target design (R-13). It is switched on only as O-30 allows (§3.7).

**§3.4, *Freshness***

> It passed with a prototype; the proof with the real code stays due (OD-6; NR-6; STP-08).

**§3.4, *History***

> a trigger refusing `UPDATE` and `DELETE` on `approval_decisions`, `approval_items` and `approval_invalidations`; today only grants protect them.

**§3.4, step-up**

> the window start decided in Rounds 24 to 26; nothing built).**

> The table is built after `0040` is resolved, so the permission cannot be used before that.

> (Round 19, decided by the founder; nothing built):**

> How the code is split (a second method, a parameter or a separate class) is left to the implementation step.

> - **Proposed additions:**

> STP-08 must prove this order free of deadlock; the shared-mode tenant role lock of O-21 is not built, so its position is design only;

> audit events (names proposed in Round 19; listed as PROPOSED in `docs/EVENT_CATALOG.md` section 5.2, not emitted by any code):

> the challenge rows and the records of failed verifications, built after `0040` is resolved. Columns decided in Rounds 25 and 26 (draft table names; final names are fixed when the migration is written; nothing is created): the challenge table has

**§3.6, first sentence**

> No permission or role has been granted to anyone.

**§3.6, amendment of 2026-12-07**

> Nothing is built; the roles and the trigger wait for `0040` and for `GrantMemberRole`/`RevokeMemberRole` (O-20).

**§3.6, O-20**

> - **Assignment needs a dedicated mechanism (O-20).** Proposal: `GrantMemberRole` and `RevokeMemberRole`.

> - `SetMemberRoles` replaces the whole list today. It must leave the dedicated rows untouched and refuse adding or removing them.

**§3.6, O-34**

> - **Database (proposal).**

> Today it deletes every row of the member and re-inserts the list (`pg-members.repository.ts:77–87`). The O-20 change must leave the two dedicated rows untouched, not only refuse them in the request.

**§3.6, X-1 roles**

> - Today five roles can confirm manually through `orders.manage`. After the change nobody can until a role is assigned.

**§3.6, Y-3**

> - Today `membership.roles_changed` records `before` and `after` but no reason (`members.ts:108–116`).

**§3.7, transition**

> #### What runs during the transition (unchanged code)

> - There is no interface for the import: only the API. The import does not check the actor today.

**§3.7, pause conditions**

> PC-3 applies **now** and is a procedure: nothing in the system enforces it.

**§3.7, PC-3**

> The pause is a written procedure: no code or database rule stops anyone today. It covers every importer of that tenant, shop staff included.

**§3.7, query of PC-3**

> No environment is deployed.

**§3.7, O-42**

> - **Serialisation (proposal, not proven).**

> TR-3 stays open until the block ships.

> - Today there is no renewal operation, no reason on grant or revoke, no lock, and a revoked row can be re-activated at database level.

**§3.7, residual risk**

> The OD-7 path is not built, and none of these cases is written or verified.

**§3.10**

> What of it is built is said step by step in [PROJECT_STATUS](../../../PROJECT_STATUS.md), and no mechanism counts as proven before its tests pass.

**§3.10, 11.D-A8**

> | What the prototype has shown. The statuses in §8 stay until the tests of 11.D pass |

**§4**

> - **Schema (planned, forward-only):**

> - **Specs to update with the implementation:**

> four system roles and their permissions (O-15, X-1)

**§5, RK-1**

> Accepted by O-38; the audit record and a notice to the owner are proposed

**§5, RK-4**

> Addressed by the serialisation design of §3.7; unproven until OPR-15 passes

**§6, heading**

> ### Technical Finding / Open: deadlocks around `MarkStaleVersions` (2026-11-29, no founder decision)

> ### Technical Finding / Open: CONS-1 and REC-1 (2026-11-29, no founder decision)

**§6, CONS-1 and REC-1**

> R-05, X-2 and R-08 are not implemented, and today's code does not guarantee the order they require.

> The stock (variant) locks are covered by no decision; they and the other flows that use stock and audit need further investigation.

**§7, NR-1 … NR-6**

> The proof asked by NR-6 was given with a prototype on 2026-12-23, together with LO-2 (11.D-A8); it stays due with the real code.

**§8, statuses**

> Statuses: *Decided; mechanism unproven* has a Founder Decision; *Open* has none. No status means tested. The full decision text is in the design section named, and every round is in the appendix.

**§9**

> The 242 tests are specified in [TEST_STRATEGY §2.6](../../TEST_STRATEGY.md). All are 📝 (specified, not written, not run). Accepting this ADR accepts the design; it does not mean any mechanism is proven. The tests must pass in CI at the Phase 11 gate, before Phase 11 is accepted.
>
> | Group | Area | Tests |
> |---|---|---|
> | CV-01 … CV-19 | content version and triggers | 19 |
> | CNF-01 … CNF-30 | confirmation, locks, policies | 30 |
> | ONE-01 … ONE-74 | one submission per order, File B, resolution, unknown outcomes, post-submission check, lookup schedule | 74 |
> | LCK-01 … LCK-19 | carrier lock and DSR | 19 |
> | CHG-01 … CHG-14 | change requests | 14 |
> | RVW-01 … RVW-04 | review items | 4 |
> | SOD-R01 … SOD-R08 | rejection separation of duties | 8 |
> | ROL-01 … ROL-39 | roles | 39 |
> | STP-01 … STP-10 | step-up TOTP | 10 |
> | TRN-01 … TRN-07 | transition | 7 |
> | OPR-01 … OPR-18 | operators and authorizations | 18 |

> SHP-01 and SHP-02 test the old behaviour, which Y-1, Y-2, Z-6 and W-1 change; their code is not changed now, they are changed at implementation, and they are not evidence of the new design. DSR-02 changes at implementation (X-7).

**§8, statuses of the rows**

> - Open: proof: O-01, O-03, O-14, O-28
> - Decided; mechanism unproven: O-02, O-04, O-05, O-10, O-11, O-16, O-18, O-19, O-21, O-23, O-25, O-27, O-29, O-30, O-31, O-32, O-33, O-35, O-36, O-37, O-38, O-39, O-40, O-41, O-42, O-43, O-44, O-45
> - Decided with conditions (N-1); design completed 2026-12-24 (11.D-A6), unproven: O-06
> - Decided with conditions (N-2); design incomplete, unproven: O-07
> - Decided 2026-12-17 (amendment C-1 … C-4, §3.3): O-08
> - Open: proof per carrier: O-09
> - Open: proof (design set by X-2): O-12
> - Decided (amended 2026-12-07); mechanism unproven: O-13, O-17
> - Decided (amended 2026-12-07: three roles); mechanism unproven: O-15, O-34
> - Open: design and build: O-20, O-22
> - Decided (amended 2026-12-07: four permissions); mechanism unproven: O-24
> - Open: counsel: O-26

## Part 2 — Full record before consolidation

<!-- BEGIN VERBATIM RECORD -->
# ADR-016 — Order confirmation on approval, post-submission lock, and SoD on payment rejection

**Status:** Proposed · 2026-11-28 · [Phase 11 – Post-E2E Hardening](../../phase-11/PHASE_11_PLAN.md).
- The founder approved business decisions 1–3 and decided OPEN-1 … OPEN-11 (see *Founder decisions*).
- The ADR stays Proposed until the technical points in *Unresolved technical points* are settled and the founder accepts it.
- On 2026-11-29 the founder approved D1 (two counters) and the per-order unique constraint as architecture, subject to the *Final design review*.
- On 2026-11-29 the founder decided the review's options (*Founder decisions on the review*: R-02, R-03, R-05, R-07 … R-10, R-12, R-13). The mechanisms that follow from them are proposals until proven; their open points are O-01 … O-45.
- On 2026-11-29 (second round) the founder decided O-02, O-04, O-05, O-10, O-11 and O-13. O-06 and O-07 stay OPEN until designed and proven (*Founder decisions on the open points*).
- On 2026-11-29 (third round) the founder decided O-15 … O-19 (*Founder decisions on O-15 … O-19*). These are design decisions: no permission or role has been granted to anyone. They add the open points and prerequisites O-20 … O-27.
- On 2026-11-29 (fourth round) the founder decided O-21, O-23, O-24, O-25 and O-27 (*Founder decisions on O-21, O-23, O-24, O-25, O-27*). They add O-28 … O-33. ADR-016 stays Proposed and Phase 11 has not started.
- On 2026-11-29 (fifth round) the founder decided O-29 … O-33 (*Founder decisions on O-29 … O-33*). O-29 narrows the O-27 grantor rule to `shop_owner`. The File B transition (O-30) has recorded risks and pause conditions. They add O-34 … O-36.
- On 2026-11-29 (sixth round) the founder decided O-34 … O-36 (*Founder decisions on O-34, O-35, O-36*). O-36 sets a pause condition that applies now and is enforced by procedure only. They add O-37 … O-39.
- On 2026-11-29 (seventh round) the founder decided O-37 … O-39 (*Founder decisions on O-37, O-38, O-39*). With today's identity model, O-39 stops File B import in any shop with an effective delegated operator. They add O-40 … O-42 and risks RK-1 … RK-5.
- On 2026-11-29 (eighth round) the founder decided O-40 … O-42 (*Founder decisions on O-40, O-41, O-42*). The File B import block now depends on the shop's `shipments.dispatch` authorizations alone. They add O-43 and O-44. No mechanism is proven.
- On 2026-11-29 (ninth round) the founder decided O-43 and O-44 (*Founder decisions on O-43, O-44*). The schema allows one decision per version, so the scope of O-44 is open (O-45).
- On 2026-11-29 (tenth round) the founder decided O-45: the scope is every version of the export batch (*Founder decision on O-45*). No mechanism is proven.
- Nothing in this ADR is implemented yet. Phase 11 implementation has not started.

## Context
The E2E run on `demo-b` (simulated carrier, 3 orders submitted) and the read-only audit that followed found the problems below.

### Orders never leave DRAFT
- An order has three states, `DRAFT | CONFIRMED | CANCELLED` (`packages/db/migrations/0014_orders.sql:19`).
- Only the manual `ConfirmOrder` use case (`orders/application/use-cases.ts:234`) moves an order to CONFIRMED.
- Approval (`DecideApproval`, `exports/application/approvals.ts`) and carrier submission do not touch the order.

### One counter does two jobs (survey for D1)
`orders.version` (`0014_orders.sql:32`) is used today both for HTTP concurrency and as the snapshot's content version.

**As the aggregate concurrency token:**
- `OrderService.lockForChange` locks the row and compares `version` with the caller's expected version (`order-service.ts:118–124`).
- The HTTP API sends it as the `ETag` and requires it as `If-Match`: missing → 428, mismatch → 412 (`orders.controller.ts`, `shared/interface/versioning.ts:6`).
- `pg-order.repository.ts` `updateOrder` runs `… version = version + 1 … WHERE id = $1 AND version = $2`. Every patch goes through it, status changes included: confirm and cancel (`use-cases.ts:251, 279`).
- `OrderService.bumpVersion` (`order-service.ts:126`) bumps it for line changes. Callers: `AddOrderItem`, `UpdateOrderItem`, `RemoveOrderItem`, `CommentProcessor.orderLine` (`comment-processor.ts:93`) and consolidation `reallocate` (`consolidation.ts:123`).
- Payments do **not** bump it: `payments/application/use-cases.ts` `finish` only refreshes the summary.
- ORD-05 asserts that confirmation bumps it (`test/orders.test.ts:170–184`).

**As the snapshot's content version:**
- `SnapshotBuilder.buildOrder` freezes `orderVersion: view.version` (`snapshot-builder.ts:60`).
- The value is stored in `order_export_items.order_version` (`0022_exports.sql:87`).
- It is hashed into `itemHash` (`canonicalJson` of the whole `FrozenItem`) and so into `content_hash` (`exports/domain/snapshot.ts:37–39, 83–90`).

**Where the snapshot is checked:**
- `DecideApproval` V-5 compares `VersionService.liveHash` with `content_hash` (`approvals.ts:97`).
- `MarkStaleVersions` (`versions.ts:166–181`) makes a live version STALE when `liveHash` moves; it is triggered by `order.*` and `payment.*` events in `worker.ts`.
- `SubmissionGate.stillFresh` (layer 2, before each carrier call; `submission-gate.ts:131–133`) requires `live.orderVersion === frozen.orderVersion`, `finalCod` equal and `itemHash` equal.
- Money changes (payments, policy) are caught by the money part of `itemHash` and by `finalCod`, not by the version.

**What this means for D1:**
- Confirming through the aggregate version at approval would move `orderVersion`.
- Every approved item would then be refused before its carrier call (`STALE_ITEM`), and the resulting `order.confirmed` recheck would invalidate the approval just given.
- Skipping the bump was rejected by the founder: CONFIRMED must bump the aggregate version.
- The two roles of the counter must therefore be separated.

**Transaction and locks in `DecideApproval`:**
- It runs in one tenant transaction and locks the batch, then the version (`approvals.ts:81–87`).
- It locks no order; V-5 reads live data without row locks.
- Today a concurrent order edit is handled after the fact: the `order.changed` recheck invalidates the decision, and `stillFresh` blocks the carrier call in between.

`address_validation_logs.order_version` (`0021_addresses.sql:57`) also records `order.version` (`address-validation.ts:84`). It is informational: the address judgement is recomputed live.

### Shipped orders can still be edited
- `OrderService.assertMutable` (`order-service.ts:113`) refuses only CANCELLED orders.
- `CheckPostSubmissionChange` (`shipping/application/tracking.ts:175`) detects a COD change only after it happened.
- `ResolveShipmentException` (`tracking.ts:234`) closes an exception with one note. It has no separate approver and no before/after data.

### A second waybill for the same order is possible (survey for D2)
**The carrier results table** (`carrier_batch_results`, migrations 0027 and 0030):
- Columns: `tenant_id, id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, cod_accepted, waybill, last_error_code, exception_code, attempts, lease_until, is_simulated, created_by, created_at, updated_at, source`.
- `order_id` is stored **directly** (`0027:12`), with `FOREIGN KEY (tenant_id, order_id) REFERENCES orders` (`0027:36`). Nothing ties it to the export item's `order_id`.
- Uniqueness exists only per export item, per client code and per waybill: `UNIQUE (tenant_id, export_item_id)`, `UNIQUE (tenant_id, client_order_code)`, the DB-5 partial unique on `(tenant_id, export_item_id) WHERE status = 'SUCCEEDED'`, and a unique on `(tenant_id, carrier_code, waybill)` (`0027:30–43`).
- `source` is `API | MANUAL_IMPORT`; a MANUAL_IMPORT row is always SUCCEEDED (`0030:6–12`).
- Statuses: `REQUESTING, SUCCEEDED, FAILED_RETRYABLE, FAILED_FINAL, UNKNOWN_NEEDS_RECONCILIATION, MANUAL_RECONCILIATION` (`0027:16`).
- `shipments` holds `order_id` and `UNIQUE (tenant_id, result_id)` (`0029:45`), so there is at most one shipment per result, but not per order.

**How a second submission can happen:**
- A MANUAL consolidation run creates a new batch (`consolidation.ts:31`; `CreateBatchForRun`, `versions.ts:131`).
- Each version includes every non-cancelled order of the livestream, shipped ones included (`snapshot-builder.ts:23` → `pg-order.repository.ts` `livestreamOrderIds`).
- The client order code is per export item (`LSC-<tenant>-<export item>`), so a second batch can submit the same order again.

**How carrier outcomes map to statuses** (`submit-approved-item.ts:126–150`):
| Carrier outcome | Status | Is it certain that no carrier order exists? |
|---|---|---|
| Validation failure before any call | FAILED_FINAL | Yes |
| Carrier rejection | FAILED_FINAL | Yes |
| Non-retryable failure | FAILED_FINAL | Yes, by the adapter contract (see T-8) |
| 5xx | FAILED_RETRYABLE | No: retried on the same row and client code |
| Answer lost, timeout, garbled answer, or `DUPLICATE_CLIENT_ORDER_CODE` | UNKNOWN_NEEDS_RECONCILIATION | No: looked up, never resent (SHP-01) |
| Lookup found nothing | FAILED_RETRYABLE (`ABSENT_AFTER_UNKNOWN`) | No: retried on the same row |
| Adapter cannot look up | MANUAL_RECONCILIATION | No |

**Historical data (read-only check on `lsc_dev`, 2026-11-28):**
- 3 rows, all `demo-b`, `SUCCEEDED`, `API`, each with a waybill.
- No order has more than one row; no order has more than one shipment.
- In every row, `order_id` equals the export item's `order_id`.

### Other findings
- **A policy change can alter a shipped order's COD without an exception.** `policy.activated` runs `RefreshOrderSummaries` and `MarkStaleVersions` but not `CheckPostSubmissionChange` (`worker.ts`).
- **Payment rejection has no separation of duties.**
  - `VerifyPayment` refuses the recorder (`payments/application/use-cases.ts:126`), and the database has `CHECK (verified_by <> recorded_by)` (`0015_payments.sql:36`).
  - `RejectPayment` (`use-cases.ts:145`) has no such check.
  - `RejectReconciliationItem` (`reconciliation.ts:257`) rejects the PENDING payment its statement import recorded, without a check. The import records `recorded_by = <importing user>` (`reconciliation.ts:174`).
  - The database knows the acting user per transaction (`app.user_id`, `app_current_user()`, `shared/infrastructure/db/db.ts:48`).

## Founder decisions (2026-11-28)
| ID | Decision |
|---|---|
| D1 | An order moves DRAFT → CONFIRMED when it is approved in an export decision; only approved orders; atomic with the decision; correct for partial decisions; never confirmed twice; a defined outcome when the order changed before the decision. No new status unless proven necessary. **CONFIRMED must bump the order's aggregate version**; a snapshot is stale only when exported content changed; concurrency control must not be weakened |
| D2 | After a successful carrier submission, fields that affect shipping or money cannot be edited directly; changes go through an exception process that records requester, approver, reason, before, after, times and result; an unknown carrier outcome is handled; the submitted snapshot stays comparable; never a second waybill |
| D3 | The recorder of a payment cannot reject it; backend check; `SEPARATION_OF_DUTIES`; other payment paths checked; verification unchanged; payment history not modified |
| OPEN-1 | Phase 11 – Post-E2E Hardening |
| OPEN-2 | Manual confirmation is kept, with restricted permission. It never replaces or bypasses export approval: carrier submission still needs an approved item of the current version |
| OPEN-3 | A CONFIRMED order never returns to DRAFT automatically; a status change back goes through the exception process |
| OPEN-4 | Every field that affects the data sent to the carrier is locked, including `notes`. `notes` is exported as File B "Ghi chu" (`0023_export_files.sql:35`, `snapshot-builder.ts:74`) |
| OPEN-5 | A new permission `orders.change_request.approve`; privileged (TOTP 2FA required); the approver must differ from the requester |
| OPEN-6 | For now a change request is recorded and approved in LSC only. Staff update the carrier portal themselves and record the outcome. No carrier API is assumed |
| OPEN-7 | Cancellation after submission is its own request kind, `CANCEL_AFTER_SUBMISSION`, on the same change-request mechanism and audit |
| OPEN-8 | A personal-data retention, anonymisation and erasure policy is designed according to legal obligations. Data needed for reconciliation and proof of transaction is never erased |
| OPEN-9 | The rejection SoD also applies to `RejectReconciliationItem` when the recorder or importer can be identified |
| OPEN-10 | Before carrier submission, resolving a review item must produce a new snapshot and invalidate the previous decision if the content changed. After submission, it goes through the exception process |
| OPEN-11 | A successfully submitted order stays locked. The lock is released only on a certain failure with confirmation that no waybill exists. Re-shipping returned goods needs its own future flow |

## Decision

### D1 — Separate the content version from the aggregate version
1. **Two counters on `orders`.**
   - `version`: unchanged meaning. It is the aggregate version: the ETag and `If-Match` token, and it is bumped by every change, **status changes included**. Confirmation by approval bumps it.
   - `content_version` (new): bumped only when content the export snapshot freezes changes:
     - ship address snapshot and its codes;
     - shipping fee;
     - order discount;
     - `notes`;
     - any line change (add, remove, quantity, line discount, ACTIVE/WAITLISTED allocation);
     - cancellation.
   - DRAFT → CONFIRMED and payments do not bump `content_version`.
2. **The snapshot freezes `content_version`.**
   - `SnapshotBuilder.buildOrder` sets `FrozenItem.orderVersion` from `content_version`. The JSON key `orderVersion` is kept, so `canonicalJson` and therefore `itemHash` and `content_hash` keep their shape.
   - `order_export_items.order_version` keeps its name; from this change on it is documented as the order's content version.
   - `stillFresh`, V-5 and `MarkStaleVersions` are unchanged in logic and compare content.
   - Detection is not weakened. Every content change still moves the frozen value, and an edit-and-revert (ABA) is still detected because the counter only grows. Money changes are still caught by `itemHash` and `finalCod`.
3. **Backfill for compatibility.**
   - The migration adds `content_version int NOT NULL` and sets it to `version` for every existing row.
   - Every existing frozen item then still matches its order: no live version goes STALE because of the migration.
   - Later bumps diverge only by status changes.
4. **The database bumps `content_version` (Founder Decision R-02).**
   - Triggers on `orders` and `order_items` compute the increment. The application never writes the column, and an older build after a rollback cannot bypass it.
   - `content_tx` limits the increment to one per order per transaction, so it never goes up twice.
   - The design is in *Founder decisions on the review*, R-02. Its proof is O-01 … O-04.
   - The first draft (application bump plus a guard) was dropped: it contradicted itself (R-02 review).
5. **Confirmation inside `DecideApproval`, atomic.**
   - In the decision transaction, after the batch and version locks and after the decision and `approval_items` are written, the policy versions read by the decision are locked (Founder Decision R-09, mechanism O-06), then each APPROVED order is locked (`SELECT … FOR UPDATE`, by ascending `order_id`, Founder Decision R-05) and checked:
     - `content_version` must equal the frozen `order_version`;
     - the order rebuilt from live data under the lock (`buildOrder`) must have the frozen `itemHash`, so content and money are both unchanged (Founder Decision R-07);
     - the status must be DRAFT or CONFIRMED.
   - The order is then updated through `updateOrder` with its current aggregate `version`: `status = 'CONFIRMED'`, `version + 1`, `content_version` unchanged.
   - Already-CONFIRMED orders are left as they are. That makes the step idempotent; it is the manual-confirmation case, OPEN-2.
   - Any failed check refuses the whole decision as `STALE_VERSION`; the transaction rolls back, so there is no decision, no item outcome and no confirmation.
   - This is stronger than today: a concurrent edit that commits after V-5 can no longer slip under an approval. The conditional update waits on the row lock and then sees the new `content_version`.
   - The lock order is batch → version → orders. No existing path takes an order lock and then a batch or version lock (survey of `MarkStaleVersions`, `ApprovalLifecycle`, `SubmitApprovedItem`, payment and order use cases). Among orders the lock order is ascending `order_id`, as in consolidation (R-05). Concurrency tests must prove the absence of deadlock (CNF-10, CNF-14, CNF-17).
6. **Event.** The approval path emits `order.confirmed` with `{ orderId, version, decisionId, source: 'approval' }`. The recheck it triggers finds `content_hash` unchanged and leaves the version alone (`MarkStaleVersions` is idempotent). One audit record `order.confirmed` per order carries `decisionId`.
7. **Repeated calls.**
   - The same Idempotency-Key replays the first answer (V-9).
   - A new key is refused with `VERSION_NOT_CURRENT`, because the request is DECIDED.
   - No second confirmation happens.
8. **Manual confirmation (OPEN-2).**
   - `ConfirmOrder` stays and bumps only `version`, so it no longer makes a pending version STALE.
   - It moves to a dedicated permission (see T-1).
   - CONFIRMED gives no carrier right. DB-4 and layer 1 still require an APPROVED item of the current version.
9. **No automatic return to DRAFT (OPEN-3).**
   - Invalidation, a later REJECTED outcome or a new version never change a CONFIRMED order's status.
   - A status change back is a change request (D2).
   - Content edits of a CONFIRMED order before submission keep today's behaviour: a new snapshot, invalidation, re-approval (APR-09). See T-2.
10. **No new order status.** Shipping states stay in `shipments`; CONFIRMED plus the carrier lock express the rule.

### D2 — Carrier lock, change requests, one live submission per order
1. **Live submission and lock.**
   - A `carrier_batch_results` row is *live* unless its status is `FAILED_FINAL`. That covers REQUESTING, SUCCEEDED, FAILED_RETRYABLE, UNKNOWN_NEEDS_RECONCILIATION and MANUAL_RECONCILIATION, for both `source` values.
   - An order with a live row is *carrier-locked*.
   - Per OPEN-11, only a certain failure with no waybill (`FAILED_FINAL`, `waybill IS NULL`) releases the lock. FAILED_RETRYABLE stays locked: the row is retried on the same client code and may still end in a waybill.
2. **One live submission per order, in the database.**
   - Partial unique index: `UNIQUE (tenant_id, order_id) WHERE status <> 'FAILED_FINAL'` on `carrier_batch_results`.
   - Because `order_id` is stored directly and could disagree with the export item, the migration also adds `UNIQUE (tenant_id, id, order_id)` on `order_export_items` and a composite foreign key `(tenant_id, export_item_id, order_id) → order_export_items (tenant_id, id, order_id)` on `carrier_batch_results`. The index is only as trustworthy as that relation.
   - Effect on UNKNOWN: a second row for the order cannot be inserted while the first is unknown, and the unknown row itself is only ever looked up (SHP-01).
   - History check: the three existing rows satisfy both constraints.
3. **Snapshot.**
   - A carrier-locked order gets a new critical exception `ALREADY_SUBMITTED` (`exports/domain/snapshot.ts`, `CRITICAL_EXCEPTIONS`).
   - Such an order is listed in File A but is not approvable and not in File B.
   - `SubmitApprovedItem` maps a unique-violation on the new index to the refusal `ORDER_ALREADY_SUBMITTED` (no 500, no carrier call).
4. **Application lock.**
   - One domain check, called from:
     - every `OrderService.lockForChange` path: `UpdateOrder`, `AddOrderItem`, `UpdateOrderItem`, `RemoveOrderItem`, `ConfirmOrder`, `CancelOrder`;
     - `CommentProcessor.orderLine`;
     - consolidation `reallocate` (locked orders are skipped);
     - `ResolveReviewItem`.
   - The refusal is `409 ORDER_LOCKED_AFTER_SUBMISSION`.
   - Per OPEN-4 the locked content is exactly the `content_version` content of D1.1, `notes` included.
5. **Payments are not locked.** Money may arrive or be refunded after shipping. `CheckPostSubmissionChange` is reused as it is, and is also run after `policy.activated` for carrier-locked orders.
6. **Change requests.**
   - **Table.** A new tenant table `order_change_requests`:
     - kinds `CHANGE` and `CANCEL_AFTER_SUBMISSION` (OPEN-7);
     - `requested_by`, `reason`;
     - `before`: the locked fields, the frozen export item id, its `item_hash` and the carrier result's `cod_sent` and waybill;
     - `proposed`;
     - `status`: REQUESTED → APPROVED | REJECTED → APPLIED | FAILED;
     - `decided_by`, `decided_at`, `decision_note`, `applied_at`;
     - `carrier_portal_outcome` and `carrier_portal_recorded_by/at` (OPEN-6).
     - It follows every tenant rule: `tenant_id`, `UNIQUE (tenant_id, id)`, composite FKs, RLS, grants, test classification. It has `CHECK (decided_by <> requested_by)` and at most one open request per order.
   - **Who.** Requesting needs `orders.manage`. Deciding needs the new privileged `orders.change_request.approve` (OPEN-5): TOTP is required by the existing privileged-permission rule (`authenticate-request.ts:50`), and requester ≠ approver.
   - **Applying.**
     - Applying happens in the approver's transaction, through the order service with an explicit, audited lock exemption.
     - It bumps `version` and `content_version`.
     - It never rewrites `order_export_items`, `approval_items`, `carrier_batch_results` or `shipments`, so the comparison with what the carrier holds stays possible.
     - `CheckPostSubmissionChange` opens `POST_SUBMISSION_FINANCIAL_CHANGE` when the COD moved.
     - The carrier is not called (OPEN-6). Staff update the carrier portal and record the outcome on the request.
     - A cancellation request marks the order CANCELLED only once the portal cancellation is recorded (T-9).
   - **Unknown outcome.** A request is refused with `409 CARRIER_OUTCOME_UNKNOWN` while the order's live row is REQUESTING or UNKNOWN_NEEDS_RECONCILIATION.
   - **No second waybill.** Neither a request nor a retry creates a carrier order: the index of D2.2 and the lookup rule of SHP-01 both hold.
7. **Review items (OPEN-10).**
   - **Before submission:** resolving a review item that changes an order bumps `content_version` through `orderLine`. The `order.changed` recheck then produces a new snapshot and invalidates the previous decision (existing APR-09 path).
   - The chosen variant must be one of the parser's `candidateVariantIds` (or, when none, in the livestream lineup).
   - The route gets `@Idempotent()`.
   - **After submission:** resolution is refused with `409 REVIEW_AFTER_SUBMISSION` and goes through a change request (T-11).
8. **Personal data (OPEN-8).**
   - Today DSR erasure is refused while a customer has a non-cancelled order without a final shipment (`privacy.ts:242`, `OPEN_ORDERS`; DSR-02).
   - Erasure pseudonymises; it does not delete money, payments or the audit chain (DSR-03).
   - The retention, anonymisation and erasure policy is a Phase 11 design deliverable with counsel input. It must keep what reconciliation and proof of transaction need.

### D3 — The recorder of a payment cannot reject it
1. **`RejectPayment`.**
   - It refuses the user who recorded the transaction with `403 SEPARATION_OF_DUTIES`, right after the status check, as `VerifyPayment` does.
   - A user without `payments.verify` still gets `403 FORBIDDEN`.
2. **`RejectReconciliationItem` (OPEN-9).** When the proposal's payment was recorded by the import (`created_transaction`), its `recorded_by` is the importing user (`reconciliation.ts:174`). That user cannot reject it: `403 SEPARATION_OF_DUTIES`. The recorder is always identifiable in the current code, so the rule always applies (T-4).
3. **Refunds and reversals** are their own PENDING transactions with their own recorder. Rejecting or verifying one is covered by the same rules. The auto-verify policy already excludes the recorder (`reconciliation.ts:114`).
4. **Database backstop.** `payment_transactions_guard` refuses a move to `REJECTED` when `app_current_user()` equals `recorded_by`. System actors (no user) are not affected.
5. **Unchanged:** verification is unchanged, payment history is not modified, and the rule applies to new rejections only.

## Alternatives considered
- **Confirm without bumping `version`** (the previous draft of this ADR): rejected by the founder. CONFIRMED must be visible to optimistic concurrency.
- **Confirm through `ConfirmOrder` unchanged:** rejected. The aggregate bump moves `orderVersion`, makes every approved item fail `stillFresh`, and the recheck invalidates the approval.
- **Drop `orderVersion` from the snapshot and rely on `itemHash` alone:** rejected. It would miss an edit-and-revert between approval and the carrier call, and it would change the hash shape of every frozen item.
- **Freeze `version` and re-freeze it after confirmation:** rejected. Snapshots are immutable (`0022_exports.sql:46`).
- **Bump `content_version` with an `order_items` trigger:** rejected for now. A row trigger fires once per item row, so one change of several lines (consolidation, cancellation) would raise the counter several times, and the application bump would add one more. It would not break the lock order today (R-04).
- **Per-order uniqueness on `shipments` only:** rejected. Shipments are created after success, too late for UNKNOWN and REQUESTING.
- **Detect-only post-submission changes:** rejected by D2.
- **A new order status:** not needed.

## Consequences
- **Schema (planned, forward-only):**
  - `orders.content_version` plus backfill and the guard trigger;
  - `order_export_items UNIQUE (tenant_id, id, order_id)`, the composite FK and the one-live-submission index on `carrier_batch_results`;
  - `order_change_requests`;
  - the `payment_transactions_guard` extension;
  - permission rows for `orders.change_request.approve` (privileged) and the manual-confirm permission (T-1), with role grants.
- **API:**
  - new 409 answers on order edits and on review resolution;
  - a new 403 on payment and reconciliation rejection;
  - change-request routes;
  - the approval response lists the confirmed orders;
  - the OpenAPI document and the web API types change.
- **Tests that change meaning:** ORD-05 still holds (manual confirm bumps `version`); CON-02 and APR-09 still hold.
- **Operations:** a shipped order is fixed only through change requests, which must ship together with the lock. A MANUAL consolidation after submission no longer re-offers shipped orders.
- **Specs to update with the implementation:** ORDER_APPROVAL_WORKFLOW §3–§7, FINANCIAL_AND_COD_RULES, AUTOMATION_WORKFLOWS, DATABASE_DESIGN, SECURITY_AND_PRIVACY (OPEN-8 policy), TEST_STRATEGY §2.6, PROJECT_STATUS.

## Final design review (2026-11-29, read-only)
The founder approved D1 (two counters) and the per-order unique constraint as architecture, on condition of this review. The options below were decided on 2026-11-29; see *Founder decisions on the review*. Each condition is **PASS** (evidence given), **FAIL** (a defect in the design or the current code) or **OPEN** (cannot be proven yet). Options are listed for every FAIL and OPEN; the founder decides. Evidence is from the code at `3740d6b` and from read-only `SELECT`s on `lsc_dev`.

### A. D1 — `content_version`

**R-01 Inventory of the order write paths — PASS (with R-03 as a finding).** Every write to `orders` or `order_items` in the code:
| Path | Writes | Order lock first | `version` today | `content_version` (proposed) |
|---|---|---|---|---|
| `UpdateOrder` (`use-cases.ts:143`) | address, fee, discount, `notes` | yes, `lockForChange` | +1 | +1 |
| `AddOrderItem` (`use-cases.ts:167–168`) | new line, stock | yes | +1 (`bumpVersion`) | +1 |
| `UpdateOrderItem` (`use-cases.ts:196–197`) | quantity, line discount, allocation | yes | +1 | +1 |
| `RemoveOrderItem` (`use-cases.ts:226–227`) | line REMOVED | yes | +1 | +1 |
| `ConfirmOrder` (`use-cases.ts:251`) | status CONFIRMED | yes | +1 | 0 |
| `CancelOrder` (`use-cases.ts:279`) | status CANCELLED, stock released | yes | +1 | +1 |
| `CreateOrder` (`use-cases.ts:88`) | insert | — | starts at 1 | starts at 1 |
| `CommentProcessor.orderLine` (`comment-processor.ts:92–93`) | new line | yes, `ensureLiveDraft` | +1 | +1 |
| consolidation `reallocate` (`consolidation.ts:100–123`) | allocation | yes, sorted by id | +1 per order | +1 per order |
| new: confirmation in `DecideApproval` (D1.5) | status CONFIRMED | yes | +1 | 0 |
| new: applying a change request (D2.6) | locked fields | yes | +1 | +1 |
| **DSR erasure** (`pg-privacy.repository.ts:162`) | `ship_address_enc`, `ship_phone_hmac` | **no** | **not bumped** | see R-03 |
| payments, reconciliation, address validation, summaries | other tables only | — | 0 | 0 |

No other `UPDATE orders`, `UPDATE order_items` or `INSERT INTO order_items` exists in `apps/` or `packages/` (search of the whole repository), and no trigger on `orders` or `order_items` exists today (migrations 0001–0038). Address validation writes only `address_validation_logs`.

**R-02 Who bumps `content_version` — FAIL in the first draft (D1.4).**
- The draft guard refuses "moving `content_version` otherwise". A line change goes through `bumpVersion`, which changes no `orders` content column, so its bump would be refused.
- If the repository *and* a trigger both add one, a content `UPDATE` would get +2.
- Options (one rule; at most +1 per `UPDATE` in every option):
  - **A. Application only, trigger checks.** The repository writes `content_version + 1` for content patches and line changes. The trigger raises when a content column changes and `NEW.content_version <> OLD.content_version + 1`, and when `content_version` moves by anything other than 0 or +1. Consequence: the previous API build (rollback) and the DSR erasure are refused by the database (R-03, R-06).
  - **B. Trigger for columns, application for lines.** The trigger sets `NEW.content_version = OLD.content_version + 1` when a content column changes and the statement left it unchanged. It accepts an explicit +1 from the application (line changes through `bumpVersion`). It raises on any other move. No double count: an explicit +1 together with a column change stays +1. The previous build keeps working; its line changes leave `content_version` behind, which `itemHash` still catches (the lines are in `FrozenRow`).
  - **C. Triggers on both tables.** A statement-level trigger on `order_items` bumps the order once per statement. It still counts several times when one change runs several statements (consolidation, cancellation), and it hides the bump from the application.
- Recommendation for discussion: **B**. Decision: founder.

**R-03 DSR erasure — FAIL (current code; it interacts with R-02).**
- Erasure rewrites `ship_address_enc` and clears `ship_phone_hmac` without touching `version` (`pg-privacy.repository.ts:162`).
- Erasure is allowed only when the customer has no open order (`privacy.ts:242`), so it can touch shipped orders. Those are still in every snapshot of their livestream (`livestreamOrderIds` excludes only CANCELLED).
- Today the changed row makes `itemHash` move, so a live version goes STALE on the next recheck (correct). Clients holding the old ETag are not told.
- Under R-02 option A the erasure is refused by the guard.
- Options:
  - **P1.** Erasure bumps `version` and `content_version` (in A: explicitly; in B: the trigger bumps `content_version`, and the statement adds `version = version + 1`).
  - **P2.** Erasure is exempt from the guard through a transaction-local setting, and keeps not bumping. The snapshot change is still caught by `itemHash`.
- Either way erasure is not blocked by the post-submission lock: D2.4 is an application check, and erasure goes through the privacy repository. Test CV-08.

**R-04 `order_items` changes and lock order — PASS (the D1.4 reason is corrected).**
- Every path that writes `order_items` locks the order first:
  - `lockForChange` (`order-service.ts:118–124`);
  - `ensureLiveDraft` (`order-service.ts:176`);
  - `reallocate` locks every order involved, sorted by id, before touching items (`consolidation.ts:98–100`).
- The stock decrement (`product_variants`) comes after the order lock in every path. Today's lock order is therefore livestream → comments → order → variant → items and reservations.
- A trigger on `order_items` that updated `orders` would find the order lock already held, so it would not invert the lock order. The first draft's reason was wrong. The real reason against it is the double count (R-02 C).

**R-05 Lock order between orders in `DecideApproval` — FAIL in the draft (D1.5).**
- The draft locks the approved orders in export-item position order. `reallocate` locks them sorted by order id.
- A MANUAL consolidation can run on the livestream while a version of it is being decided. Two transactions locking an overlapping set of orders in different orders can deadlock. PostgreSQL detects it and aborts one of them: a failed request, not corrupted data.
- Comment processing locks orders in comment order, but always under the livestream lock (`live/application/use-cases.ts:259`), as consolidation does.
- Options:
  - **L1.** `DecideApproval` locks the orders sorted by order id, like `reallocate`.
  - **L2.** `DecideApproval` first locks the livestream row (`FOR UPDATE`, before the batch), so it serialises with consolidation and comment processing, then locks the orders sorted by id. The full lock order is livestream → batch → version → orders. No path takes batch → livestream (survey of `versions.ts`, `approvals.ts`, `consolidation.ts`). L2 also stops consolidation from changing allocations between V-5 and the order locks.
- Test CNF-14.

**R-06 Backfill, snapshot hash, ETag, rollback, old data.**
| Check | Result | Evidence |
|---|---|---|
| Backfill keeps every frozen item fresh | PASS | Frozen items store `order_version` (`0022:87`). After `content_version = version`, `buildOrder` gives the same `orderVersion`, so `itemHash` and `content_hash` are unchanged. `lsc_dev`: 4 frozen items, 0 with `order_version` above the live `version`; versions range from 2 to 3 |
| Hash shape | PASS | The key `orderVersion` and every other `FrozenItem` field stay as they are (`snapshot.ts:37–44`). The order's `status` is not part of `FrozenItem`, so confirmation leaves `itemHash` unchanged and the `order.confirmed` recheck (`worker.ts:55`) changes nothing |
| ETag / If-Match | PASS | `version` keeps its meaning. Confirmation by approval bumps it, so a client holding the old ETag gets 412 (CNF-08). That is the founder's requirement, not a regression |
| Migration rollback | PASS | Each migration file runs in one transaction (`packages/db/src/migrate.ts:47–54`), so a failure leaves nothing. Migrations are forward-only (no down files): "rollback" means a restore or a new forward migration. Order of the steps: add the column, backfill, `SET NOT NULL` and `CHECK (content_version >= 1)`, then create the guard trigger |
| Previous API build on the new schema | FAIL with A, PASS with B (R-02) | With A every content `UPDATE` of the old build is refused. With B the old build works. Its snapshots freeze `version`, which differs from `content_version` after any confirmation, so its `stillFresh` refuses and its versions go STALE: it fails closed (CV-09) |
| Export versions frozen before the migration | PASS | Same as the backfill row. A frozen item of a superseded or stale version is never compared again |

**R-07 A payment between V-5 and the order lock — FAIL for atomicity on money; the carrier is still protected.**
- Every manual payment path locks the order first:
  - `RecordPayment` (`payments/application/use-cases.ts:69`);
  - `VerifyPayment` (`:122`);
  - `RejectPayment` (`:159`);
  - `RecordRefund` (`:203`);
  - confirming and rejecting a reconciliation item (`reconciliation.ts:219, 273`).
- Payments do not bump `content_version`. A payment that commits after V-5 has read live data, but before the decision locks the order, passes the D1.5 check, so the decision approves money that has changed.
- What still protects the carrier:
  - the `payment.*` recheck makes the version STALE and invalidates the decision (`worker.ts:58–61`, `versions.ts:166–181`);
  - layer 2 refuses the carrier call (`finalCod` and `itemHash`, `submission-gate.ts:131–133`).
- The order stays CONFIRMED (OPEN-3); its content did not change.
- Options:
  - **M1.** Under the order lock, `DecideApproval` rebuilds each approved order (`buildOrder`) and compares `itemHash` with the frozen one. A mismatch refuses the whole decision (`STALE_VERSION`). This closes the window for every path that locks the order first.
  - **M2.** Keep the D1.5 check on `content_version` only, and rely on the recheck and layer 2.
- Test CNF-12.

**R-08 Statement import does not lock the order — FAIL (existing code).**
- `ImportStatement` inserts PENDING payments and, under the reconciliation policy, may auto-verify them (`reconciliation.ts:116`).
- It reads the order without a lock (`reconciliation.ts:158`); `applyPolicy` locks only the payment row.
- An auto-verified payment therefore changes `finalCod` without taking the order lock, and M1 alone does not cover it. The `payment.verified` event is still emitted, so the recheck and layer 2 hold.
- Options:
  - **I1.** The import locks the orders it touches, sorted by id, before inserting or verifying. That is the rule the other payment paths already follow (`use-cases.ts:122` comment).
  - **I2.** Accept it, and rely on the recheck and layer 2.
- Test CNF-13.

**R-09 A policy activation during a decision — OPEN.**
- Activating a policy changes the COD of every open order and locks no order.
- It is caught after the fact: `policy.activated` runs `MarkStaleVersions` over all versions (`worker.ts:67–69`), and layer 2 checks again.
- Options:
  - **PL1.** `DecideApproval` reads the financial and approval policies `FOR SHARE`, and activation locks the same rows `FOR UPDATE`. Whether this fully serialises depends on how activation switches the active row, which has not been checked in detail.
  - **PL2.** Accept the after-the-fact path.
- Test CNF-15.

**R-10 A payment between `stillFresh` and the carrier call — OPEN (existing behaviour).**
- `stillFresh` reads without a lock (`submit-approved-item.ts:75`). DB-6 compares `cod_sent` with the *frozen* `final_cod` only (`0027:84`).
- The carrier call is outside any transaction (`submit-approved-item.ts:121–127`). A payment verified in that window leaves the carrier with the old, higher COD.
- After submission, `CheckPostSubmissionChange` (`worker.ts:48`) opens `POST_SUBMISSION_FINANCIAL_CHANGE`. D2.5 keeps payments unlocked.
- Options:
  - **S1.** `stillFresh` takes the order `FOR SHARE` until the REQUESTING row commits. That narrows the window to the carrier call itself, which cannot be closed.
  - **S2.** Keep it as it is: the exception process handles it.
- Test CNF-16.

### B. One live submission per order

**R-11 FAILED_FINAL never carries a waybill in LSC — PASS.**
- `CHECK ((status = 'SUCCEEDED') = (waybill IS NOT NULL))` (`0027:38`): no status other than SUCCEEDED has a waybill.
- The guard trigger makes SUCCEEDED and FAILED_FINAL terminal, and the submission facts (`order_id`, `export_item_id`, `cod_sent`, …) immutable (`0027:52–62`).
- MANUAL_IMPORT rows are always SUCCEEDED (`0030:12`).
- Code paths that write FAILED_FINAL (`submit-approved-item.ts:101, 144, 145`):
  - adapter validation before any call;
  - a carrier rejection other than `DUPLICATE_CLIENT_ORDER_CODE`;
  - a non-retryable failure.
- A lookup never writes FAILED_FINAL (`:135–139`).
- `lsc_dev`: 3 rows, all SUCCEEDED with a waybill; 0 FAILED_FINAL.

**R-12 FAILED_FINAL proves no carrier order — FAIL in one case.**
- A row that failed with a 5xx (FAILED_RETRYABLE) is restarted on the same client code (`submit-approved-item.ts:79–82`, `attempts + 1`). The 5xx may have created the order at the carrier.
- If the retry then gets a final rejection with another code (for example a validation rule changed at the carrier), the row becomes FAILED_FINAL. The partial index would then free the order, although a carrier order from the first attempt may exist.
- Only `DUPLICATE_CLIENT_ORDER_CODE` is mapped to UNKNOWN today.
- `lsc_dev`: 0 FAILED_FINAL rows with `attempts > 1`.
- Options:
  - **F1.** On a final rejection or a non-retryable failure of a row with `attempts > 1`, look the client code up first. FOUND → SUCCEEDED; ABSENT → FAILED_FINAL; lookup unavailable → UNKNOWN; lookup not supported → MANUAL_RECONCILIATION.
  - **F2.** Always map it to MANUAL_RECONCILIATION: the order stays locked and a person decides.
  - **F3.** FAILED_FINAL frees the order only when `attempts = 1`; the index predicate becomes `WHERE NOT (status = 'FAILED_FINAL' AND attempts = 1)`.
- T-8 (the adapter contract) still applies to the first attempt. Test ONE-11.

**R-13 Manual paths around the index — OPEN.**
- **Result import.** The result import (`shipping/application/result-import.ts`) inserts MANUAL_IMPORT rows. A row for an order that already has a live API row will hit the new index. It must be listed for review, not fail the whole import (ONE-12).
- **Manual upload to the carrier portal.** A shop can upload File B to the carrier portal outside LSC. LSC cannot see that upload until the portal's result file is imported, and in that window an API submission of the same order is possible. The index cannot prevent this.
  - **MP1.** Document it as a procedure rule: do not mix a portal upload and an API dispatch for one version.
  - **MP2.** Downloading File B of a version marks the version as handed to the portal and blocks API dispatch of it.
- **MANUAL_RECONCILIATION has no exit today.** No code moves a row out of it, so under the index its order stays locked forever.
  - **MR1.** Resolve it through the change-request mechanism: record the waybill found, or record confirmed absence (→ FAILED_FINAL) with proof.
  - **MR2.** A dedicated, privileged "resolve carrier outcome" use case.

**R-14 Preflight of the migration — specification.**
- The migration starts with a `DO` block that runs the checks below across all tenants. The migration runs as the table owner, and the tables do not use `FORCE ROW LEVEL SECURITY`.
- When a blocking check finds rows, it raises an error naming the check and the count. The whole migration rolls back.
- The same queries ship as a read-only script, to run before deployment and on the restore-drill copy.

| Check | Query (outline) | `lsc_dev` 2026-11-29 |
|---|---|---|
| P1 Two live rows for one order (blocking) | `GROUP BY tenant_id, order_id HAVING count(*) > 1` over `status <> 'FAILED_FINAL'` | 0 |
| P2 `order_id` differs from the export item (blocking) | join `order_export_items` on `(tenant_id, export_item_id)`, `e.order_id <> r.order_id` | 0 |
| P3 FAILED_FINAL with a waybill (blocking) | `status = 'FAILED_FINAL' AND waybill IS NOT NULL`; redundant with the CHECK, kept as a guard | 0 |
| P4 Duplicates for `UNIQUE (tenant_id, id, order_id)` | none possible: `id` is the primary key | — |
| P5 FAILED_FINAL with `attempts > 1` (listed) | for a person to check under R-12 | 0 |
| P6 More than one shipment per order (listed) | `GROUP BY tenant_id, order_id HAVING count(*) > 1` on `shipments` | 0 |

- Order of the steps: preflight, then `UNIQUE (tenant_id, id, order_id)` on `order_export_items`, then the composite FK on `carrier_batch_results`, then the partial unique index.
- The migration is one transaction, so the index is built without `CONCURRENTLY` and blocks writes to `carrier_batch_results` while it runs. That is acceptable at the current size (3 rows). Measure it on the restore-drill copy (ONE-06).
- Test ONE-07.

**R-15 Two workers submitting the same order — specification.**
- **Setup:**
  - one order in two batches, each with a current, approved version (a MANUAL consolidation creates the second batch);
  - two approval items;
  - a simulated carrier that counts `createOrder` calls;
  - two database connections.
- **Run:** each worker runs `SubmitApprovedItem` up to the REQUESTING insert and waits at a barrier; both are released together.
- **Expected:**
  - the second insert waits on the first transaction;
  - when the first commits, the second gets a unique violation and is refused with `ORDER_ALREADY_SUBMITTED`, without a call;
  - there is exactly one row and one `createOrder` call, plus an audit record `shipping.submission_refused`;
  - repeated 50 times (ONE-08).
- **Variants:**
  - the first transaction rolls back: the second proceeds, still with exactly one call (ONE-09);
  - the refusal inside a dispatch does not stop the other items (ONE-10).

**R-16 Handling the unique violation.**
- A unique violation aborts the PostgreSQL transaction.
- The use case must catch it outside the plan transaction (or use a savepoint around the insert) and write the refusal audit in a fresh transaction. Otherwise the refusal is lost with the rollback.

### Summary
| Condition | Status |
|---|---|
| 1. Inventory of the write paths (R-01) | PASS; the erasure path is a finding (R-03, FAIL) |
| 2. Trigger or application bump, no double count (R-02) | FAIL in the draft; options A, B, C |
| 3. `order_items`, lock order, deadlock (R-04, R-05) | R-04 PASS; R-05 FAIL, options L1, L2 |
| 4. Payments changing COD during approval and before submission (R-07 … R-10) | R-07 FAIL, R-08 FAIL, R-09 OPEN, R-10 OPEN. In every case layer 2 still protects the carrier |
| 5. Backfill, hash, ETag, rollback, old data (R-06) | PASS, except the previous API build under option A |
| 6. FAILED_FINAL and waybills (R-11, R-12) | R-11 PASS; R-12 FAIL, options F1, F2, F3 |
| 7. Preflight and the two-worker test (R-14 … R-16) | specified; R-13 OPEN |

## Founder decisions on the review (2026-11-29)
These decisions replace the options listed in the *Final design review* above; that section stays as the record of the review. Every row is a **Founder Decision**. Where the decision needs a technical mechanism that is not yet proven, the mechanism below is a proposal, and its proof is an **OPEN** point (O-01 … O-14). Nothing is implemented, and Phase 11 does not start until the founder accepts this ADR.

| ID | Founder Decision |
|---|---|
| R-02 | The database is the last line of defence for `content_version`, on both `orders` and `order_items`. The trigger/application split is redesigned so that `content_version` never goes up twice for one change. Writes of an older application build after a rollback cannot change content without `content_version` moving. A trigger on `order_items` is analysed for the number of increments per transaction and for deadlocks. Nothing is implemented until correctness is proven |
| R-03 | **P1.** A change of order content made by an erasure or anonymisation request bumps both `version` and `content_version`. A DSR can never be used to get around the post-submission lock. It needs its own process that checks retention obligations, keeps the mandatory data and is audited |
| R-05 | **L1.** Every flow that locks several orders, approval included, locks them by ascending `order_id`, as consolidation does. Concurrency and deadlock tests are added |
| R-07 | **M1.** After the order locks and before the decision is accepted, each approved order is rebuilt and its `itemHash` compared with the frozen one. If the content or the money changed, the decision is refused with `STALE_VERSION` and the transaction rolls back |
| R-08 | **I1.** The statement import locks the orders concerned, by ascending `order_id`, before it records or verifies any payment. No statement-import path may skip the order lock |
| R-09 | **PL1.** The policy records are locked during the decision. The orders whose COD a policy change affects are identified and checked. A policy change can never alter the COD of an order already submitted to the carrier without an exception being created |
| R-10 | **S1.** The submission holds the order `FOR SHARE` until the REQUESTING row is written. Every payment write path is verified to take a compatible lock. A payment that arrives after REQUESTING is handled explicitly |
| R-12 | **F1 with F2.** If any attempt on a row had an uncertain outcome, the carrier is looked up before the row may become FAILED_FINAL. If the absence cannot be verified, the row becomes MANUAL_RECONCILIATION. `attempts = 1` is not proof of a certain failure |
| R-13 (File B / API) | **MP1, plus MP2 controls when a user records the start of a manual File B submission.** API and File B can never be mixed in one version. LSC never assumes that File B was uploaded |
| R-13 (MANUAL_RECONCILIATION) | **MR2.** A dedicated use case with a special permission resolves it, with evidence, the resolver, a reason, the outcome and an audit record. A change request never unlocks an order by itself |

### Design that follows from the decisions (proposal; proof required)

**R-02 — `content_version` owned by the database.**
1. **Columns.**
   - `orders.content_version int NOT NULL` (backfilled from `version`).
   - `orders.content_tx xid8`: the transaction that last bumped it; NULL after the backfill.
2. **The application never writes either column.**
   - `lsc_app` loses `UPDATE` on both: the table-wide `GRANT UPDATE ON orders` (`0014_orders.sql:101`) becomes a column list without them.
   - The `orders` trigger also overwrites any value a statement supplies. So no build, old or new, can set them.
3. **Trigger on `orders`** (`BEFORE UPDATE`, row level):
   - `changed` is true when one of the T-6 content columns differs, or when the `order_items` trigger marked this order in this transaction (point 4).
   - If `changed` and `OLD.content_tx` is not the current transaction: `content_version = OLD + 1` and `content_tx = pg_current_xact_id()`.
   - In every other case both columns keep their old values.
   - When a content column of `orders` changes, it also refuses the statement unless `NEW.version > OLD.version`. Today's `updateOrder` always bumps `version`, so the old build passes this check. The erasure statement must bump `version` (R-03).
4. **Trigger on `order_items`** (`AFTER INSERT OR UPDATE`, row level; `lsc_app` has no `DELETE`, `0014_orders.sql:101`):
   - **When it fires:** only when a content column changes: `variant_id`, `sku`, `product_name`, `quantity`, `unit_price`, `line_discount`, `status`. It refuses a change of `order_id`.
   - **What it does:** it marks the order (a transaction-local setting) and runs `UPDATE orders SET updated_at = updated_at WHERE tenant_id = … AND id = … AND content_tx IS DISTINCT FROM pg_current_xact_id()`.
   - **Effect:** the first line change of the transaction bumps the order once; later ones find `content_tx` already current and update nothing.
5. **No double count.**
   - Only the `orders` trigger computes the increment, and `content_tx` limits it to one per order per transaction, whatever mix of order and line changes the transaction makes.
   - `bumpVersion` keeps bumping `version` only.
   - Expected result: `content_version` grows by exactly 1 for every transaction that changed content (CV-11).
6. **Old build after an application rollback.** Its writes go through the same triggers, so content cannot change without `content_version` moving. Its snapshots freeze `version`, which differs from `content_version`, so they fail closed (R-06; CV-12).
7. **Locks and deadlocks.**
   - The `order_items` trigger needs the order row in `FOR NO KEY UPDATE` mode. Every item writer of today already holds `FOR UPDATE` on the order (R-04), so it takes no new lock.
   - The foreign-key `KEY SHARE` taken by an item insert does not conflict with `NO KEY UPDATE`. That is different from the `KEY SHARE` then `FOR UPDATE` pattern that deadlocked in LOAD-01.
   - A writer that did not lock the order first would take the order lock after its item row lock. That is safe for one order, but not across several (O-04).
8. **Why one counter per transaction is enough.**
   - The snapshot compares the counter and `itemHash`. Several changes in one transaction cannot be told apart by a reader anyway, because nobody sees the intermediate state.
   - What must be ruled out is a snapshot frozen inside the same transaction as a later content change (O-03).

**R-03 — DSR (P1).**
- The erasure statement on `orders` adds `version = version + 1`. `content_version` then moves through the trigger.
- Erasure does not touch an order that is carrier-locked. How the rest of the request is answered is open (O-05).
- The anonymisation of carrier-locked and shipped orders belongs to the retention process of 11.I. It is a dedicated use case that checks the retention period and the mandatory fields (order reference, money, waybill, COD), is audited, and bumps both counters.

**R-05 — Lock order (L1).**
- Rule: a transaction that locks several orders locks them by ascending `order_id`, after the livestream, batch and version locks it needs, in that order.
- Flows that lock several orders:
  - `reallocate` (`consolidation.ts:99–100`, already sorted);
  - the confirmation in `DecideApproval` (D1.5);
  - the statement import (R-08).
- Comment processing locks orders in comment order, under the livestream lock (O-12).

**R-07 — Recheck under the lock (M1).**
- `DecideApproval` locks the approved orders (R-05) and the policy rows (R-09).
- It then rebuilds each approved order with `SnapshotBuilder.buildOrder`. It requires `itemHash` equal to the frozen one and `content_version` equal to the frozen `order_version`.
- Any difference refuses the whole decision as `STALE_VERSION`; nothing is written. Orders the decision rejects are not locked. A change to them is caught by the existing recheck.

**R-08 — Statement import (I1).**
- The import first reads every line and resolves the referenced orders without writing.
- It then locks all of them by ascending `order_id`, and only then inserts, matches and auto-verifies payments.
- Writes to `payment_transactions` happen only in `RecordPayment`, `VerifyPayment`, `RejectPayment`, `RecordRefund`, `ImportStatement`, `ConfirmReconciliationItem` and `RejectReconciliationItem`. All except `ImportStatement` already lock the order first (R-07). A test enumerates these write paths (CNF-17).

**R-09 — Policies (PL1).**
- `DecideApproval` and the submission transaction lock the policy versions they read. Activation then waits for them, and they wait for an activation in progress.
- The mechanism is open (O-06): a lock on `WHERE status = 'ACTIVE'` is not enough.
- The orders a COD-changing activation affects are identified (open orders and carrier-locked orders). For every carrier-locked order whose live COD now differs from the COD sent, an exception is opened. Today's check covers only orders with a shipment (O-07).

**R-10 — Payment and submission (S1).**
- **Lock order of the submission transaction:**
  1. the carrier result row (`forExportItem … FOR UPDATE`, `submit-approved-item.ts:60`);
  2. the order `FOR SHARE`;
  3. `stillFresh`;
  4. the REQUESTING insert, then commit.
- **Payment writers:** all of them take `FOR UPDATE` on the order (after R-08). `FOR UPDATE` conflicts with `FOR SHARE`, so they wait until the REQUESTING row is committed. Order edits wait too.
- **A payment after REQUESTING:**
  - The row ends SUCCEEDED: an exception (O-07).
  - The row ends FAILED_RETRYABLE: the retry runs `stillFresh` again (`submit-approved-item.ts:75` comes before `restart` at `:81`), so it is refused `STALE_ITEM` and never resent. The outcome of the earlier attempt is still uncertain, so it goes to the lookup of R-12 and, if needed, to MR2 (O-08).
  - The row is UNKNOWN: it is only looked up (SHP-01). A row found with a COD different from the live one gets the exception.

**R-12 — FAILED_FINAL (F1 + F2).**
- **Marker.** A row records `uncertain_at` the first time any attempt has an uncertain outcome: 5xx, timeout, garbled answer, `DUPLICATE_CLIENT_ORDER_CODE`, or a lease that expired while REQUESTING. It is never cleared.
- **Before FAILED_FINAL on a marked row:** a lookup by client code. FOUND → SUCCEEDED. ABSENT → FAILED_FINAL with `absence_verified_at` and the lookup evidence. Lookup unavailable or not supported → MANUAL_RECONCILIATION.
- **Database backstop:** `CHECK (status <> 'FAILED_FINAL' OR uncertain_at IS NULL OR absence_verified_at IS NOT NULL)`.
- **What `attempts` means:** it counts attempts and proves nothing. An unmarked row reaches FAILED_FINAL only through the outcomes that are certain by the adapter contract (T-8, O-09).

**R-13 — File B and API (MP1 + MP2).**
- Each export version gets a submission channel: NULL, `API` or `FILE_B`.
- The first API dispatch sets `API`.
- A user action "start manual File B submission" sets `FILE_B`. It is audited, records the user and the time, and needs a permission (O-10).
- **Downloading File B never sets the channel.** LSC does not infer an upload.
- Once set, the channel never changes. API dispatch of a FILE_B version, and a result import into an API version, are refused. A trigger on `carrier_batch_results` checks that `source` matches the version's channel.
- MP1 becomes a written procedure rule.
- The same order in two versions on different channels is open (O-11).

**R-13 — MANUAL_RECONCILIATION (MR2).**
- **The use case.** A dedicated use case `ResolveCarrierOutcome` with a new privileged permission (TOTP required) records:
  - the resolver;
  - the reason;
  - the evidence, stored as a file;
  - the outcome: FOUND, with waybill and COD accepted → SUCCEEDED and a shipment; or CONFIRMED_ABSENT → FAILED_FINAL with `absence_verified_at`.
- **Record and audit.** One `carrier_result_resolutions` row, with the full tenant-table rules, plus an audit record and an event.
- **Database backstop.** A move out of MANUAL_RECONCILIATION is refused unless a resolution row exists for the result.
- **Change requests.** A change request never unlocks an order; only this use case or a certain failure does.
- Open: the permission name, its roles, and whether the resolver must differ from the submitter (O-13).

### Open technical points after the decisions
| ID | Point | Proof or decision needed |
|---|---|---|
| O-01 | The R-02 triggers are correct: `SECURITY DEFINER` on the `order_items` trigger function, so that `lsc_app` needs no `UPDATE` grant on the two new columns. The function owner bypasses RLS (no `FORCE`), so it must filter by `tenant_id` itself | Tests CV-11 … CV-15; review of the function |
| O-02 | A line change bumps `orders.version` only because the application calls `bumpVersion`. The database does not enforce it for line changes. A deferred constraint trigger could check at commit that `version` moved in any transaction that moved `content_version` | Founder Decision (second round): enforced in the database; mechanism OPEN until CV-17, CV-18 |
| O-03 | No transaction freezes a snapshot and then changes content of the same order (the per-transaction counter would hide the second change). Today versions are generated in their own transactions (`CreateBatchForRun`, `MarkStaleVersions`, `RegenerateVersion`) | Code inspection and a test (CV-16) |
| O-04 | An item writer that does not lock its order first. None exists today (R-04). Options: a test that fails on such a path, or the `order_items` trigger also requires the order lock | Founder Decision (second round): protected in the database (`NOWAIT` trigger); OPEN until CV-19, CNF-21, CNF-22 |
| O-05 | A DSR erasure for a customer with a carrier-locked order: refuse the whole request, or erase what is allowed and report the locked orders as retained for the 11.I process | Founder Decision (second round): partial DSR; OPEN until LCK-15, LCK-16; sub-point O-16 |
| O-06 | The PL1 lock. `active()` reads `WHERE key = $1 AND status = 'ACTIVE'` (`pg-policy.repository.ts:32`), and activation supersedes the old row and activates the new one (`:60–66`). A `FOR SHARE` on that query that waits for an activation re-checks the old row, finds it SUPERSEDED, and can return nothing. `PolicyReader.get` would then fall back to the defaults (`policies.ts:51`). Options: lock all rows of the key, or a per-key head row | OPEN (founder: no silent fallback); design and tests CNF-19, CNF-23 |
| O-07 | `CheckPostSubmissionChange` looks only at shipments (`tracking.ts:186`). A SUCCEEDED row whose shipment is not created yet, and REQUESTING, UNKNOWN and FAILED_RETRYABLE rows, get no exception when a policy or a payment changes the COD. It must cover every live carrier row. It must also be decided whether policy-driven exceptions are opened in the activation transaction or through the outbox (at least once) | OPEN (founder: every live carrier row, not only shipments); design and tests CNF-20, ONE-25 |
| O-08 | FAILED_RETRYABLE whose retry is refused `STALE_ITEM` after a payment: the row stays live and the order stays locked. It needs the R-12 lookup, then MR2, as an explicit path | Design and test ONE-13 |
| O-09 | Whether a carrier lookup answer ABSENT proves absence (carrier eventual consistency). This extends T-8 to real adapters | Per carrier, at adapter time (8.7) |
| O-10 | The permission for "start manual File B submission", and whether starting it needs a second person | Founder Decision (second round): `batches.submit_file_b`; existing tenants O-15 |
| O-11 | The same order in two versions: one started as FILE_B and not yet imported, the other dispatched by API. The index sees the File B submission only after import. Options: the FILE_B start writes a live placeholder row per approved item, counted by the index, or an order-level flag | Founder Decision (second round): per-order index covers File B; OPEN until ONE-21, ONE-22 |
| O-12 | Comment processing locks several orders in comment order. It always runs under the livestream lock, and versions exist only after consolidation has processed every pending comment (`comment-processor.ts:117–120`). Late comments go to review. The proof that it never overlaps `DecideApproval` is still to be written; otherwise it must sort its locks too | Test CNF-14 extension |
| O-13 | MR2: permission name, roles, and whether the resolver must differ from the user who submitted | Founder Decision (second round): `carrier.reconciliation.resolve` with SoD; roles O-17 |
| O-14 | Lock order with new D2 paths: a change-request or lock check that locks the order and then the carrier result `FOR UPDATE` would invert the R-10 order. Rule: such paths read carrier results without a lock | Review at implementation; CNF-10 |

### Founder decisions on the open points (2026-11-29, second round)
Each row below is a **Founder Decision**. It closes the decision part of its O-point. The mechanism under it is a proposal; it stays **OPEN** until the listed tests pass. O-06 and O-07 stay **OPEN** until a design and tests prove them.

| ID | Founder Decision |
|---|---|
| O-02 | A change of `order_items` must bump both `orders.version` and `content_version`, enforced by the database |
| O-04 | The order → item lock order is protected in the database, not only by tests. If a trigger is not safe, another database mechanism is proposed with its evidence |
| O-05 | A DSR is processed partially. Data that is carrier-locked or that must be retained is kept, the requester is told why, and an audit record is written |
| O-10 | A new permission `batches.submit_file_b`, privileged (2FA required), granted by default only to `shop_owner` and `shop_manager` |
| O-11 | An order can never be in both an API and a FILE_B submission while either is live. This is protected in the database by the same per-order mechanism that prevents a second submission |
| O-13 | A new permission `carrier.reconciliation.resolve`, privileged (2FA required). The resolver must differ from the user who started the submission and from the user who created the reconciliation request |

**Check of permissions, roles, 2FA and database constraints (read-only, 2026-11-29):**
- **Permission codes.** `permissions.code` must match `^[a-z]+(\.[a-z_]+)+$` (`0001_foundation.sql:37`). `batches.submit_file_b`, `carrier.reconciliation.resolve` and `orders.change_request.approve` all match. Existing codes use `carriers.manage` and `reconciliation.manage`; the founder chose the new name `carrier.reconciliation.resolve`.
- **What 2FA means today.**
  - `is_privileged = true` makes TOTP mandatory for any member who holds the permission (`0001:39–40`).
  - A privileged member without TOTP gets only a restricted token (`authenticate-request.ts:50`).
  - There is no per-action re-verification (step-up) today. "2FA required" therefore means "the holder must have TOTP enabled" (O-18).
- **Default roles.**
  - New tenants get the system roles from `system_role_template_permissions` (`platform_provision_tenant`, `0009_roles_per_directive.sql:64–75`).
  - *(Superseded by O-24, fourth round: the templates gain nothing; the permissions live only in the two dedicated roles.)* The new permissions go to the `shop_owner` and `shop_manager` templates only. Both roles already hold privileged permissions (`batches.approve`, `0004:47–48` and the rename in `0009`), so their 2FA obligation does not change.
- **Existing tenants: no grant to current users.**
  - Earlier migrations added new permissions to the existing system roles of every tenant (`0009:45–48`). Doing that here would give the new permissions to every current shop owner and shop manager. That conflicts with "no new permission for current users".
  - The API has no endpoint to edit a role's permissions. `roles.manage` is declared in the catalog, but only `SetMemberRoles` exists (`members.controller.ts:36`). So an existing tenant would have no way to obtain the permission at all. Decision needed: O-15.
- **Operators (Central Operations).** An operator's permissions are its operator role ∩ the shop's authorization scopes. A scope must be listed in `delegable_scopes` (`0010_central_operations.sql:25–33`, trigger at `:99–107`). The new permissions are not added there, so operators never get them by default (O-19).
- **Who started a submission.** `carrier_dispatches.requested_by` is `NOT NULL` (`0028_dispatches.sql:35`). Dispatch items reference the approval item (`0028:53, 62`). The worker runs each item as the dispatch requester (`dispatch.ts:122`), so `carrier_batch_results.created_by` is the requester of the first dispatch. A later "retry failed" dispatch by another user does not change `created_by`.

#### O-02 — Version bump for line changes, enforced at commit
- **What the `orders` trigger records.** Besides `content_tx` (R-02), the trigger sets `version_tx = pg_current_xact_id()` whenever `NEW.version > OLD.version`. `version_tx` is a new column the application cannot write.
- **The check.** A deferred constraint trigger (`CREATE CONSTRAINT TRIGGER … AFTER UPDATE ON orders DEFERRABLE INITIALLY DEFERRED`) fires for rows whose `content_tx` is the current transaction. At commit it re-reads the row and raises unless `version_tx = content_tx`.
- **Result:** every transaction that changed order content, lines included, must also have bumped `version`, or it cannot commit.
- **Why not bump `version` in the `order_items` trigger.** `bumpVersion` updates `… WHERE version = <the version read at lock time>` (`order-service.ts:126–127`, `pg-order.repository.ts` `updateOrder`). If the trigger had already bumped `version`, that update would match no row and every line change would end in a version conflict, for the old build as well. The deferred check accepts today's flow unchanged: the line write, then `bumpVersion`, then commit.
- **Remaining risk.** A session that runs `SET CONSTRAINTS ALL IMMEDIATE` makes the check run early and fail. That fails closed.
- Tests CV-17, CV-18.

#### O-04 — Lock order order → item in the database
- **Mechanism.** A `BEFORE INSERT OR UPDATE` row trigger on `order_items` runs `SELECT 1 FROM orders WHERE tenant_id = NEW.tenant_id AND id = NEW.order_id FOR UPDATE NOWAIT`.
- **Three cases:**
  1. The transaction already holds the order lock (every path of today, R-04). PostgreSQL grants a lock the transaction already holds without waiting, so nothing changes.
  2. Nobody holds it. The writer acquires it, so the order is locked before the item row is written and before the R-02 trigger updates the order.
  3. Another transaction holds it. `NOWAIT` raises `55P03 lock_not_available` instead of waiting, and the write is refused. It is retryable and fails closed.
- **Why this cannot deadlock.** A deadlock needs a cycle of transactions that each *wait*. With `NOWAIT` the order lock is never waited for from inside an item write. So no such wait can be part of a cycle: an item writer that holds item rows can never block on an order. That is the PostgreSQL rule for `NOWAIT`: "the statement reports an error, rather than waiting, if a selected row cannot be locked immediately".
- **Why not a trigger that waits.** `FOR UPDATE` without `NOWAIT` would wait while holding the item row, which is exactly the inverted order. The R-02 `order_items` trigger alone (`UPDATE orders`) would also wait in case 3. With this trigger placed before it, the R-02 trigger always finds the lock already held.
- **Cost.** In case 3 the writer gets an error instead of waiting. A path that forgot `lockForChange` fails visibly under concurrency instead of deadlocking. Every correct path is unaffected.
- **Not covered.** Writers of `product_variants` and `stock_reservations`. The order → variant order stays an application rule, checked by CNF-21.
- **OPEN until proven** by CV-19, CNF-21 and CNF-22.

#### O-05 — Partial DSR
- **What is erased.** The erasure covers what it may: customer profile, addresses, identities, comments and webhook payloads (`pg-privacy.repository.ts:142–184`), and the delivery data of orders that are neither carrier-locked nor under a retention obligation.
- **What is kept, with a reason code per item:**
  - `CARRIER_LOCKED`: the order has a live carrier row;
  - `RETENTION_REQUIRED`: the data is needed for reconciliation or proof of transaction (orders with payments, shipments or COD remittances), until the retention period of 11.I ends.
- **How it is recorded.** The DSR record lists the kept items, the reason codes and the retention basis. The response to the requester states them. The audit record `privacy.erasure_completed` carries the counts per reason.
- **When an order address is erased** (allowed case), the statement bumps `version`, and `content_version` moves through the trigger (R-03).
- **Open (O-16):** today a customer with an open order (non-cancelled, without a final shipment) is refused as a whole (`OPEN_ORDERS`, `privacy.ts:242–243`). It must be decided whether that refusal stays, or whether such orders also become "kept, reason `OPEN_ORDER`".
- The anonymisation of kept data when retention ends belongs to the 11.I process.
- Tests LCK-15, LCK-16.

#### O-10 — `batches.submit_file_b`
- Privileged, so the holder must have TOTP enabled (O-18).
- *(Superseded by O-24, fourth round.)* Default grant: the `shop_owner` and `shop_manager` templates only. Existing tenants are handled as decided in O-15. It is not delegable to operators (O-19).
- It guards the user action "start manual File B submission" (R-13). Downloading File B keeps its current permission and never sets the channel.
- Tests ONE-19, ONE-20.

#### O-11 — One live submission per order across API and File B
- **The placeholder row.** Starting a manual File B submission writes one `carrier_batch_results` row per approved item of the version, in the same transaction as the channel change:
  - source `MANUAL_IMPORT`;
  - a new status `MANUAL_SUBMITTING`;
  - no waybill;
  - `created_by` set to the user who started it;
  - `uncertain_at` set at creation (R-12): LSC does not know whether the portal received it, so the row can become FAILED_FINAL only with `absence_verified_at`.
  The DB-4/DB-6 trigger checks each insert as it does today (`0027:47–88`).
- **The shared index.** The partial unique index `UNIQUE (tenant_id, order_id) WHERE status <> 'FAILED_FINAL'` (D2.2) counts these rows. So an order with a live File B row cannot get an API row, and the reverse, in any version. One mechanism covers both channels.
- **How the File B row ends.**
  - The result import completes the existing row (→ SUCCEEDED with waybill) instead of inserting a new one.
  - Rows the result file does not contain stay `MANUAL_SUBMITTING` and are resolved through `ResolveCarrierOutcome` (MR2), with evidence, to SUCCEEDED or to FAILED_FINAL with `absence_verified_at`.
  - LSC never assumes that a portal upload did or did not happen.
- **Constraints to change.** `CHECK (source = 'API' OR status = 'SUCCEEDED')` (`0030:12`) becomes `source = 'API' OR status IN ('SUCCEEDED', 'MANUAL_SUBMITTING', 'FAILED_FINAL')`. The status list (`0027:16`) gains `MANUAL_SUBMITTING`. The waybill CHECK (`0027:38`) is unchanged.
- **Placeholder rows are also live carrier rows** for the lock (D2.1) and for CheckPostSubmissionChange (O-07).
- **OPEN** until ONE-21 and ONE-22 pass.

#### O-13 — `carrier.reconciliation.resolve` and separation of duties
- Privileged (TOTP).
- **The two-step flow.** A reconciliation request is a row in a new `carrier_reconciliation_requests` table, with `requested_by` and a reason. It is opened:
  - by a user, for any row in MANUAL_RECONCILIATION, UNKNOWN_NEEDS_RECONCILIATION or MANUAL_SUBMITTING;
  - or by the system when a row enters MANUAL_RECONCILIATION (`requested_by` NULL).
  `ResolveCarrierOutcome` resolves an open request.
- **Who may resolve.** The resolver must differ from all of these:
  - the result's `created_by`;
  - every `requested_by` of a dispatch that contains the approval item;
  - the user who started the File B submission;
  - the request's `requested_by`.
- **Database backstop.** `CHECK (resolved_by <> requested_by)` on the request row. A trigger on the resolution row checks the submitters through `carrier_dispatch_items` → `carrier_dispatches.requested_by` and `carrier_batch_results.created_by`. It reads `app_current_user()`, as D3.4 does.
- **Open:** the default roles for this permission (O-17). A resolution never unlocks an order because of a change request (R-13).
- Tests ONE-23, ONE-24.

#### O-06 and O-07 — still OPEN (acceptance criteria set by the founder)
- **O-06.**
  - `PolicyReader` must never fall back to the defaults silently when the active policy cannot be determined because of a concurrent update.
  - The defaults stay allowed only when the key has never had an approved version.
  - A transient "no active row" must end in a retry or an error, never in the defaults.
  - Design pending; tests CNF-19 and CNF-23.
- **O-07.**
  - `CheckPostSubmissionChange` must consider every live carrier row of the order: REQUESTING, SUCCEEDED, FAILED_RETRYABLE, UNKNOWN_NEEDS_RECONCILIATION, MANUAL_RECONCILIATION and MANUAL_SUBMITTING. It must not depend on a shipment having been created.
  - It compares the live COD with `cod_sent`, and with `cod_accepted` once known.
  - Design pending; tests CNF-20 and ONE-25.

#### Open points added in this round
| ID | Point | Needed |
|---|---|---|
| O-15 | How existing tenants obtain `batches.submit_file_b` and `carrier.reconciliation.resolve` (and later `orders.change_request.approve` and the manual-confirm permission, T-1) without granting them to current users. Options: a new, empty system role per tenant (e.g. `file_b_submitter`, `carrier_resolver`), assigned explicitly through the existing `SetMemberRoles` (needs `members.manage`, privileged); a role-permission editing API (new scope); or a grant to existing roles approved separately by the founder | Founder Decision (third round): two minimum roles, assigned to nobody; prerequisite O-20 |
| O-16 | Whether the whole-request `OPEN_ORDERS` refusal of DSR stays, or open orders become "kept, reason `OPEN_ORDER`" in the partial DSR | Founder Decision (third round): partial DSR, `OPEN_ORDER` minimum data; dependency O-26 |
| O-17 | Default roles for `carrier.reconciliation.resolve` (the decision fixes the permission, 2FA and SoD, not the roles) | Founder Decision (third round): only `shop_owner`/`shop_manager` eligible; no bypass; O-21, O-25 |
| O-18 | "2FA required" is met by enrolment (the holder must have TOTP enabled). Whether the two new actions also need a fresh TOTP code per action (step-up), which does not exist today | Founder Decision (third round): fresh TOTP per action, server-side; prerequisite O-22 |
| O-19 | Whether the new permissions may be delegated to operators (add them to `delegable_scopes`) or stay shop-only | Founder Decision (third round): no operator delegation; a future ADR is required |

### Founder decisions on O-15 … O-19 (2026-11-29, third round)
Each row is a **Founder Decision** about the design. None of them grants a permission or a role to any user. Every mechanism below stays **OPEN** until its tests pass. Some depend on prerequisites that do not exist in the code yet (O-20 … O-27).

| ID | Founder Decision |
|---|---|
| O-15 | Existing tenants get two new system roles, each with the minimum permission and assigned to no current member: `carrier_file_submitter` (only `batches.submit_file_b`) and `carrier_reconciliation_resolver` (only `carrier.reconciliation.resolve`). A role is given only by a deliberate member assignment, and assigning a new role must never remove the member's current roles. If the current API cannot assign safely, the missing part is recorded and a dedicated mechanism proposed; nothing is built in this step |
| O-16 | A DSR is never refused as a whole because of open orders. Fields that can lawfully be erased or anonymised are; only the minimum data an open order really needs is kept, marked `OPEN_ORDER`. The DSR record and the answer to the requester state: which fields were not erased or anonymised, the reason and purpose, the legal basis, and the condition or date of the next review. `OPEN_ORDER` never keeps the whole customer profile, and never overrides the carrier lock or a legal retention requirement |
| O-17 | Only `shop_owner` and `shop_manager` members are eligible to be assigned `carrier_reconciliation_resolver`. It is never assigned automatically. The O-13 separation of duties stays: the resolver differs from the result's creator, the dispatch requesters, the File B starter and the reconciliation requester. If no eligible person exists, the action is refused; there is no bypass |
| O-18 | A fresh TOTP verification at the moment of each action is required for "start manual File B submission" and for `ResolveCarrierOutcome`. `totp_enabled = true` or enrolment is not enough. It is checked on the server, bound to the user, the tenant and the action. No TOTP code or secret is logged. If step-up authentication does not exist, it is a prerequisite of both actions; a check in the user interface only is not acceptable |
| O-19 | No operator gets `batches.submit_file_b` or `carrier.reconciliation.resolve` in this phase. Neither is added to `delegable_scopes`, and no cross-tenant grant exception is made. Delegation to operators later needs its own ADR (tenant, scope, duration, grantor, audit) |

**Check of the current code (read-only, 2026-11-29):**
- **`SetMemberRoles` replaces the whole list.** `PUT /members/:id/roles` takes the full list of role codes (`members.controller.ts:36–41`).
  - The use case deletes every role of the member and inserts the list it received (`members.ts:78–122`; `pg-members.repository.ts:77–87`: `DELETE FROM tenant_member_roles WHERE membership_id = $1`, then one `INSERT` per role).
  - A member keeps a current role only if the caller sends it again.
- **No precondition.**
  - Calls are serialised per tenant by an advisory lock (`pg-members.repository.ts:54–56`). But the route has no `If-Match` and no expected list, so a caller working from a stale list silently drops a role granted in between.
  - The drop is visible only in the audit record (`membership.roles_changed` with `before` and `after`, `members.ts:104–111`).
- **Grant history is overwritten.** The kept roles are re-inserted, so their `granted_at` and `granted_by` (`0001_foundation.sql:86–95`, table renamed in 0006) become the time and user of the latest call.
- **No eligibility rule.** Any role except the owner role can be given by a holder of `members.manage` (privileged). The owner role needs an owner (`members.ts:99–103`). Nothing requires a member to hold `shop_owner` or `shop_manager` before receiving a role.
- **Conclusion:** the current API **cannot** assign the new roles safely under O-15 and O-17. A dedicated mechanism is required (O-20, O-21).
- **No step-up TOTP.**
  - TOTP is checked only at login (`complete-mfa-login.ts:21`) and at enrolment (`mfa-enrollment.ts`).
  - `TotpChecker.check` (`totp-checker.ts`) already verifies on the server, is rate-limited per user, and consumes the time step atomically, so a code is never accepted twice. It can be the building block, but no action uses it today (O-22).
- **Logging.** Request bodies are never logged, and secrets are redacted (`shared/infrastructure/observability/logging.ts:8, 35`). A TOTP code sent in an action body is therefore not logged by the HTTP layer. The audit records must still never include it (STP-04).
- **Operators.**
  - `operator_role_permissions.permission_code` references `delegable_scopes` (`0010_central_operations.sql:51`).
  - `service_authorizations.scopes` are checked against `delegable_scopes` by a trigger (`0010:99–107`).
  - Keeping the two permissions out of `delegable_scopes` therefore keeps them out of every operator role and every authorization, in the database (OPR-01, OPR-02).

#### O-15 — Two minimum roles, assigned deliberately
- **Catalog:** two new system role templates, with exactly the permission named in O-15.
- **Existing tenants:** the migration creates the two roles in every tenant, with **no** `tenant_member_roles` rows. No existing member gains anything (ROL-01).
- **New tenants:** provisioning creates them the same way (`platform_provision_tenant`, `0009_roles_per_directive.sql:63–75`). Whether new tenants' `shop_owner`/`shop_manager` templates also carry the permissions directly is O-24.
- **Assignment needs a dedicated mechanism (O-20).** Proposal: `GrantMemberRole` and `RevokeMemberRole`.
  - Each adds or removes **one** role and leaves the member's other roles and their `granted_at`/`granted_by` untouched.
  - Both are idempotent and audited, and need `members.manage`.
  - `SetMemberRoles` then refuses to add or remove the two restricted roles, so the only way to give them is the deliberate single-role action.

#### O-16 — DSR with open orders
- **Today:** the whole request is refused (`OPEN_ORDERS`, `privacy.ts:242–243`). That changes to a partial DSR.
- **Erased or anonymised:**
  - customer profile;
  - addresses not used by an open order;
  - identities, comments and webhook payloads, as today (`pg-privacy.repository.ts:142–184`);
  - the delivery data of orders that are neither open, carrier-locked nor under retention.
- **Kept, per order:**
  - `OPEN_ORDER`: the open order's delivery snapshot (recipient, phone, address line, codes) and the data its money needs.
  - `CARRIER_LOCKED`: the order is not modified at all.
  - `RETENTION_REQUIRED`: what reconciliation and proof of transaction need.
  - `OPEN_ORDER` never keeps the customer profile as a whole.
- **Record and answer:** the DSR record and the response list per kept field the reason, the purpose, the legal basis and the review condition, for example "when the order is delivered or cancelled" or "at the end of the retention period". The audit record carries the counts per reason code.
- **Review:** when an open order closes, a follow-up erasure of its kept fields is due. It needs its own audited step and bumps `version` and `content_version` (R-03).
- **Dependency:** the legal basis and the periods need counsel (T-10, O-26).

#### O-17 — Eligibility and separation of duties for resolving
- **Eligibility:** `GrantMemberRole` for `carrier_reconciliation_resolver` refuses members who hold neither `shop_owner` nor `shop_manager`.
- **Database backstop:** a trigger on `tenant_member_roles` refuses the row when the member holds neither role.
- **At action time:** `ResolveCarrierOutcome` checks again that the resolver still holds `shop_owner` or `shop_manager`. A member who lost them keeps the role row but cannot act. Whether the role is also revoked automatically is O-21.
- **Separation of duties:** as decided in O-13 (ONE-24).
- **No eligible resolver:** the action is refused with `NO_ELIGIBLE_RESOLVER`, or with `SEPARATION_OF_DUTIES` for the person trying. The carrier row stays live and the order stays locked; there is no bypass. A one-person shop can therefore never resolve its own case (O-25).

#### O-18 — Step-up TOTP for the two actions
- **Prerequisite:** server-side step-up authentication (O-22). Both actions may be implemented only after it exists and its tests pass.
- **Mechanism (proposal):**
  - The action request carries a TOTP code in its body.
  - In the action's own transaction, the use case calls `TotpChecker.check(userId, code)`. That call verifies the code, consumes the time step and applies the rate limit.
  - A wrong code refuses the action with `401 STEP_UP_REQUIRED`. A consumed step refuses a replay.
  - A rolled-back action also rolls back the step consumption, so the same code can be retried.
- **Binding:**
  - User: the code is checked against the authenticated user's own secret.
  - Tenant and action: the check happens inside the tenant transaction of that one request and is never reusable. There is no step-up token, so a verification cannot be carried to another action or tenant.
  - The audit record of the action carries `stepUp: { method: 'totp', step: <time step number> }`, never the code.
- **Idempotency:** a replay with the same Idempotency-Key returns the first answer and performs nothing again, so it needs no new code (STP-05).
- **Not acceptable:** a check in the web client only. The BFF passes the code through; the API decides.
- **Open (O-23):** the time-step consumption is shared with login, so a code used to log in cannot be reused for an action in the same 30-second step. That is acceptable but must be shown to users.

#### O-19 — No operators
- The two permissions are not in `delegable_scopes`, so the database already keeps them out of operator roles and service authorizations (`0010:51, 99–107`).
- The use cases also refuse an operator actor (`auth.actor.kind === 'operator'`) with `403 OPERATOR_NOT_ALLOWED`, as a second layer.
- Delegation later requires a new ADR.

#### Open points and new dependencies after the third round
| ID | Point | Needed |
|---|---|---|
| O-20 | Prerequisite of O-15: a single-role grant and revoke (`GrantMemberRole` and `RevokeMemberRole`) that keeps every other role and its history, and `SetMemberRoles` refusing the restricted roles. Not built | Design review, then ROL-02 … ROL-05 |
| O-21 | When a resolver loses `shop_owner`/`shop_manager`: keep the role and refuse at action time (proposed), or revoke `carrier_reconciliation_resolver` automatically in the same transaction | Founder Decision (fourth round): keep the role, re-check at every call, refuse and audit; no automatic revocation |
| O-22 | Prerequisite of O-18: server-side step-up TOTP in action use cases (`TotpChecker` reused). Not built | Design review, then STP-01 … STP-05 |
| O-23 | The TOTP time step is shared between login and actions (one use per 30 s step) | Founder Decision (fourth round): one use per time step across login and step-up; concurrency handled by the existing conditional update; O-28 |
| O-24 | New tenants: are `batches.submit_file_b` (O-10) and `carrier.reconciliation.resolve` in the `shop_owner`/`shop_manager` templates directly, or only through the two new roles? O-10 said "default to shop_owner and shop_manager"; O-15 and O-17 say "assigned explicitly". The two decisions must be reconciled for new tenants | Founder Decision (fourth round): no template change; dedicated roles only, assigned to nobody; O-30 |
| O-25 | A shop whose only eligible members are also the submitters, for example a one-person shop, can never resolve a MANUAL_RECONCILIATION. Its order stays locked (O-17: no bypass) | Founder Decision (fourth round): deliberate limit, stays MANUAL_RECONCILIATION; future ADR for a controlled exception process |
| O-26 | O-16 needs, per kept field, the legal basis and the review period. These require counsel (T-10). Until then the DSR record can name only the reason and the review condition, not a legal basis | Counsel (Phase 10 Part B) |
| O-27 | Eligibility to be assigned `carrier_file_submitter`. O-17 restricts only the resolver role; no rule is set for the File B role | Founder Decision (fourth round): only `shop_owner`/`shop_manager` with `members.manage`, no self-grant, reason audited; O-29, O-32, O-33 |

Still OPEN from earlier rounds:
- O-01, O-03, O-06, O-07, O-08, O-09, O-12, O-14;
- the mechanisms of O-02, O-04, O-05, O-11 and O-13 until their tests pass;
- T-1 … T-11 where not settled.

### Founder decisions on O-21, O-23, O-24, O-25, O-27 (2026-11-29, fourth round)
Each row is a **Founder Decision** about the design. Nothing is granted, built or migrated. The mechanisms stay **OPEN** until their tests pass. O-24 supersedes the "default grant" wording of O-10 (second round).

| ID | Founder Decision |
|---|---|
| O-21 | The `carrier_reconciliation_resolver` role is kept when its holder loses `shop_owner`/`shop_manager`, and is never revoked automatically. Every `ResolveCarrierOutcome` call re-checks three things: the member still has the resolver role; the member still has `shop_owner` or `shop_manager`; the member meets every O-13 separation-of-duties condition. If any check fails, the action is refused and audited |
| O-23 | A TOTP time step is used once only, across the whole system, shared by login and step-up. A code used to log in cannot be used for a privileged action in the same time step. Requirements: replay protection on the server; two concurrent requests with the same code handled safely; no TOTP code in logs or audit; only the minimum needed against replay is stored; concurrency tests and tests of one code used for two purposes |
| O-24 | Neither `batches.submit_file_b` nor `carrier.reconciliation.resolve` is added to the `shop_owner` or `shop_manager` templates. The two permissions exist only in `carrier_file_submitter` and `carrier_reconciliation_resolver`. The two roles are assigned automatically to no member, new tenants included. They are assigned only through `GrantMemberRole`/`RevokeMemberRole`, after O-20 is built and tested. `shop_owner` and `shop_manager` are eligibility roles only; they do not hold the two permissions |
| O-25 | Separation of duties is never bypassed. With no independent eligible person, the row stays `MANUAL_RECONCILIATION`. It is not unlocked or resent automatically, and a submitter never resolves its own submission. This is recorded as a deliberate operational limit. A future ADR will design a controlled exception-support process: independent resolver, evidence, strong authentication, scope of delegation, audit. The current operator permissions are not used for it, and O-19 is not bypassed |
| O-27 | Only a `shop_owner` or `shop_manager` who also holds the member-management permission may grant or revoke `carrier_file_submitter`. No operator may assign it across tenants. A grantor cannot grant the role to themselves. Every grant and revocation is audited with grantor, recipient, time and reason. Granting it never grants the resolver role |

**Check of the current code (read-only, 2026-11-29):**
- **TOTP replay protection exists.**
  - `consumeTotpStep` runs `UPDATE users SET totp_last_used_step = $2 … WHERE id = $1 AND (totp_last_used_step IS NULL OR totp_last_used_step < $2)` (`pg-identity.repository.ts:80–88`).
  - The only replay state is one integer per user, the last used time step. The code itself is never stored.
  - The step is per user across all tenants, because `users` is global. A code consumed in one tenant cannot be used in another.
  - `verifyTotp` accepts the current step ±1 (`shared/infrastructure/security/totp.ts:63–66`). Because the stored step must strictly increase, a code of an older step is also refused once a newer step was used.
- **Concurrency of the same code.**
  - Two transactions running that `UPDATE` for the same user serialise on the user row. Under READ COMMITTED the second one, once the first commits, re-checks the `WHERE` on the new row: `totp_last_used_step < step` is false, so it updates 0 rows and is refused.
  - If the first transaction rolls back, the second succeeds. Exactly one use succeeds either way.
  - The row lock is held until the consuming transaction ends. Step-up must therefore run as the **first** statement of the action transaction (O-28), so that it takes the user row lock before any tenant lock, and keep login transactions short.
- **`members.manage` is not held by `shop_manager` by default.**
  - The `shop_manager` template (renamed from `ops_manager`) has `members.read` but not `members.manage` (`0004_rbac_catalog.sql:46–49`).
  - `shop_admin` has `members.manage` (`0004:41–42`) but is not allowed by O-27.
  - With today's templates, only `shop_owner` can grant `carrier_file_submitter` (O-29).
- **Operators cannot manage members.** `members.manage` is not in `delegable_scopes` (`0010_central_operations.sql:28–33`), so no operator can assign roles in a shop. That is a database fact (OPR-01 extends to it).
- **The audit has no reason today.** `SetMemberRoles` audits `before` and `after` only (`members.ts:108–116`). `GrantMemberRole`/`RevokeMemberRole` (O-20) need a mandatory reason field.

#### O-21 — Re-checks at action time
- **Order of the checks:**
  1. In the same request, before any change, `ResolveCarrierOutcome` checks:
     - the step-up code (O-23);
     - the resolver role;
     - `shop_owner` or `shop_manager`;
     - the O-13 separation of duties.
  2. Each check reads the member's roles in the action transaction, after taking the tenant's role lock in shared mode (`pg_advisory_xact_lock_shared` on the key that role changes lock exclusively, `pg-members.repository.ts:54–56`). So no role change can commit between the check and the action.
- **Refusal audit.** A refusal (`RESOLVER_ROLE_MISSING`, `RESOLVER_NOT_ELIGIBLE`, `SEPARATION_OF_DUTIES`) is audited as `carrier.resolution_refused`. The action transaction rolls back, so this audit is written in a fresh transaction, as R-16 does for submission refusals.
- **No revocation.** Nothing revokes the role. Losing `shop_owner`/`shop_manager` only makes the next call fail.

#### O-23 — One use per time step
- **Unchanged:** the replay rule of `consumeTotpStep`. Login, enrolment and step-up all go through `TotpChecker.check`, so a step consumed by one cannot be used by another.
- **Proposed additions:**
  - step-up runs first in the action transaction (O-28);
  - the audit of a privileged action records `stepUp: { method: 'totp' }` and the step number;
  - wrong-code responses never reveal whether the code was valid but already used. Both answer `401 STEP_UP_REQUIRED`.
- **Not stored:** the code, the secret, or any history beyond `totp_last_used_step`.

#### O-24 — Templates
- **Templates:** `shop_owner` and `shop_manager` gain nothing. The two new roles are the only holders of the two permissions.
- **Provisioning:** for new tenants, `platform_provision_tenant` creates both roles with zero members.
- **Consequence:** in every tenant, nobody can start a manual File B submission or resolve a carrier outcome until an owner grants a role through O-20.
- **This affects an existing feature.** The manual File B result import of Phase 8.5 (EXP-12) would, under R-13, require the FILE_B channel and therefore the new role and step-up. So it is unusable until O-20 and O-22 ship (O-30).
- **Supersedes** the "templates only" bullets of the second round (O-10).

#### O-25 — No independent resolver
- **Unchanged:** O-17 and ONE-26. The row stays `MANUAL_RECONCILIATION`, the order stays carrier-locked, and nothing is retried, resent or unlocked.
- **Operator view:** the case is shown as `AWAITING_INDEPENDENT_RESOLVER` and logged as a known operational limit.
- **Future work:** the controlled exception process is a separate, future ADR, not part of Phase 11. Neither operator permissions nor any cross-tenant path may be used for it.

#### O-27 — Assigning `carrier_file_submitter`
- **Grantor rules.** `GrantMemberRole`/`RevokeMemberRole` for this role require all of the following:
  - *(narrowed by O-29, fifth round: the caller must hold `shop_owner`)* the caller holds `members.manage`, plus `shop_owner` or `shop_manager`;
  - the caller is not an operator;
  - the caller is not the recipient (no self-grant);
  - a reason is given.
- **Audit.** The record carries grantor, recipient, role, time and reason. The role row keeps `granted_by` and `granted_at` (`0001_foundation.sql:86–95`).
- **Database backstop.** A trigger on `tenant_member_roles` for this role:
  - refuses `granted_by` equal to the recipient's user;
  - refuses a grantor who does not hold `shop_owner` or `shop_manager` in the tenant;
  - reads the acting user from `app_current_user()`.
- **Independence from the resolver role.** Granting it never touches `carrier_reconciliation_resolver`. The two roles are granted by separate calls.

#### Open points and dependencies after the fourth round
| ID | Point | Needed |
|---|---|---|
| O-28 | Step-up as the first statement of the action transaction, so the `users` row lock taken by `consumeTotpStep` comes before every tenant lock. Prove no deadlock with login, refresh and enrolment of the same user | Test STP-08 |
| O-29 | O-27 requires `members.manage`, which the default `shop_manager` lacks. Today only `shop_owner` can grant `carrier_file_submitter`. Options: accept that; or give `shop_manager` a narrower grant right only for this role (a new permission), without `members.manage` | Founder Decision (fifth round): only `shop_owner` grants or revokes `carrier_file_submitter`; no `members.manage` for `shop_manager`; extension needs its own ADR |
| O-30 | Under R-13 and O-24, the existing manual File B result import (Phase 8.5) needs the FILE_B channel, so it needs the new role and step-up. It is unusable until O-20 and O-22 ship. Options: build O-20 and O-22 before the R-13 channel change (proposed order); or keep the import working without the channel until then, with the mixing risk of R-13 | Founder Decision (fifth round): O-20 and O-22 before R-13; the old import stays as a transition mechanism with risks TR-1 … TR-7 and pause conditions PC-1 … PC-5; O-36 |
| O-31 | Who may grant or revoke `carrier_reconciliation_resolver`, and whether self-grant is forbidden for it too. O-27 sets these rules only for `carrier_file_submitter` | Founder Decision (fifth round): only `shop_owner` grants or revokes the resolver role; recipient per O-17; no self-grant; no bypass |
| O-32 | Who is eligible to *receive* `carrier_file_submitter`. O-27 sets the grantor, not the recipient; O-17 restricts only the resolver role | Founder Decision (fifth round): recipients hold `order_staff` or `shop_manager`; never automatic or to operators; O-34 |
| O-33 | Whether a member may revoke their own `carrier_file_submitter` or `carrier_reconciliation_resolver` role (self-revocation reduces rights and does not break SoD) | Founder Decision (fifth round): self-revocation allowed and audited; no self-regrant; O-25 applies; O-35 |

Still OPEN:
- O-01, O-03, O-06, O-07, O-08, O-09, O-12, O-14, O-20, O-22, O-26;
- the mechanisms of O-02, O-04, O-05, O-11, O-13, O-15 … O-19, O-21, O-23, O-24, O-27 until their tests pass;
- T-1 … T-11 where not settled.

### Founder decisions on O-29 … O-33 (2026-11-29, fifth round)
Each row is a **Founder Decision** about the design. Nothing is granted, built, migrated or switched. The mechanisms stay **OPEN** until their tests pass. O-29 narrows the grantor rule of O-27.

| ID | Founder Decision |
|---|---|
| O-29 | In the first stage only `shop_owner` may grant or revoke `carrier_file_submitter`. `shop_manager` does not get `members.manage` for this. Extending the grant right to `shop_manager` later needs a dedicated permission, limited to the role it may grant, and its own ADR |
| O-30 | O-20 (`GrantMemberRole`/`RevokeMemberRole`) and O-22 (step-up TOTP) are finished before the R-13 mechanism is switched on. Until then the current File B result import stays, as a **transition mechanism, not the target design**. It is not declared to meet the step-up TOTP requirement. The channel of existing export versions is not changed; old data and states are not converted; no user gets new rights. Before R-13 is switched on, O-20, O-22 and the anti-duplicate tests must be complete. No real carrier is called during testing. The residual security risks of the transition are recorded, and operations that cannot continue safely get explicit pause conditions |
| O-31 | Only `shop_owner` may grant or revoke `carrier_reconciliation_resolver`. The recipient must meet O-17. The grantor cannot assign the role to themselves. The O-13 separation of duties stays; without an eligible person the action is refused, with no bypass |
| O-32 | Only members who currently hold `order_staff` or `shop_manager` are eligible to receive `carrier_file_submitter`. It is not given automatically to all members of those roles, never to an operator, and never in a way that breaks the separation of duties with the resolver role. Granting still follows O-29, through O-20 once built |
| O-33 | A member may revoke their own `carrier_file_submitter` or `carrier_reconciliation_resolver` role. Self-regrant and self-elevation are not allowed. The revocation is audited; it does not erase assignment or action history; it does not change recorded dispatch requesters; it does not disturb operations in progress; and permissions are re-checked at the next operation. If it leaves the tenant without an eligible resolver, O-25 applies |

**Consistency check with O-10, O-15, O-17, O-24, O-27:**
| Earlier decision | Effect of this round |
|---|---|
| O-10 (second round) | Its default template grant was already superseded by O-24. Unchanged: the permission is privileged |
| O-15 | Unchanged: two minimum roles, no members at creation. O-29, O-31 and O-33 set who may grant and revoke them |
| O-17 | Unchanged for the resolver recipient (`shop_owner` or `shop_manager`). With O-31 (no self-grant): in a shop whose only `shop_owner` is the only eligible person, nobody can ever be resolver. A `shop_manager`, or a second owner, must exist. Otherwise O-25 applies |
| O-24 | Unchanged: no template holds the two permissions |
| O-27 | **Narrowed**: the grantor of `carrier_file_submitter` is `shop_owner` only, not "`shop_owner` or `shop_manager` with `members.manage`". Kept: no operator, no self-grant, a reason, full audit, never the resolver role as a side effect |

**New interactions found:**
- **A `shop_manager` can be eligible for both roles** (O-17 and O-32). O-32 forbids an assignment that "breaks the separation of duties with the resolver role". Two readings are possible; O-34 decides:
  - **(a) Mutual exclusion:** one member never holds both roles. Proposed, because it is the reading that can be enforced at assignment time, by the use case and a database trigger.
  - **(b) Per case only:** both roles allowed; the O-13 check refuses a resolver who started the File B submission or requested the dispatch.
- **`order_staff` holds no privileged permission today** (`0004_rbac_catalog.sql:53–55`). Receiving `carrier_file_submitter` makes the member privileged, so their next token is restricted until TOTP is enrolled (`authenticate-request.ts:50`). That is intended, but it must be shown to the owner when granting.
- **Self-revocation.**
  - `RevokeMemberRole` accepts the caller as the member only for the two dedicated roles. It needs no `members.manage`, because it only removes a right.
  - Whether it needs step-up is O-35.
  - The two-role rule of O-34 (a) cannot be broken by revocation.
- **History.**
  - A revocation deletes the `tenant_member_roles` row, and with it `granted_at`/`granted_by`.
  - The authoritative history is the append-only, hash-chained audit: the `membership.role_granted` and `membership.role_revoked` records with grantor, recipient, role, time and reason.
  - Earlier actions keep their own records: audit records, `carrier_dispatches.requested_by`, `carrier_batch_results.created_by`. `lsc_app` cannot update `requested_by` (column grants, `0028_dispatches.sql:78–80`), so a revocation can never rewrite who started a dispatch.
- **Operations in progress.**
  - `ResolveCarrierOutcome` and the File B start hold the tenant role lock in shared mode during their transaction (O-21). A revocation takes the same lock exclusively, so it waits until the running action commits, and it is never applied in the middle of it.
  - The next call re-checks the roles (O-21).
  - A dispatch already running keeps its requester; new dispatches check the current permissions.

#### O-30 — The File B transition: residual risks and pause conditions
**What runs during the transition (unchanged code):**
- Downloading File B needs `batches.read` (`exports.controller.ts:121–124`).
- Importing the carrier's result file needs `shipments.dispatch` (`dispatch.controller.ts:72–77`). That permission is privileged and is held by `shop_owner` and `shop_manager`.
- The import accepts versions in `APPROVED`, `PARTIALLY_APPROVED` or `PARTIALLY_SUBMITTED` (`result-import.ts:16`). It records a `MANUAL_IMPORT` SUCCEEDED row only for an approved item that is not yet submitted (`result-import.ts:20–21`, EXP-12). The DB-4/DB-6 trigger checks it again.

**Residual security risks:**
| # | Risk during the transition | Why it exists | Mitigation in the transition |
|---|---|---|---|
| TR-1 | The import has no step-up TOTP | O-22 is not built | Stated, not claimed as met (O-30). The importer still needs a privileged permission, so TOTP enrolment is required |
| TR-2 | The import is done by `shipments.dispatch` holders, not by `carrier_file_submitter` | The dedicated role is assigned through O-20, which is not built | Accepted for the transition. No new rights are given |
| TR-3 | An operator authorized with the delegable scope `shipments.dispatch` (`0010_central_operations.sql:28–33`) can import File B results in a shop. O-19 keeps operators out of the new File B role, but not out of the old import | The old import uses an old, delegable permission | Pause condition PC-3 (sixth round: paused until the operator block of O-36 ships) |
| TR-4 | A portal upload and an API dispatch of the same version can be mixed. `PARTIALLY_SUBMITTED` versions accept imports, and no submission channel exists yet | R-13 is not switched on | Procedure rule MP1; PC-1 and PC-2 |
| TR-5 | The same order can reach the carrier twice through two versions (API in one, portal in another) | Prevented only once the per-order unique index (D2.2) is deployed; it does not depend on R-13 | PC-1: the index (11.B, ONE-02 … ONE-12) ships before the transition is relied on |
| TR-6 | LSC cannot see a portal upload until its result is imported | By nature of the manual channel | The ALREADY_SUBMITTED exclusion works only after import. PC-2 |
| TR-7 | A `MANUAL_IMPORT` row created in the transition has no File B starter and no `uncertain_at` | Those columns come with R-12 and R-13 | Old rows are not converted (O-30). Imported rows are SUCCEEDED with a waybill, so no uncertain row is created |

**Pause conditions (an operation stops with a clear refusal or a written procedure stop; a control is never skipped silently):**
- **PC-1.** Until the per-order unique index (D2.2) is deployed and ONE-02 … ONE-12 pass, File B import and API dispatch must not both be used for orders of the same livestream. LSC cannot enforce this before the index exists, so it is a written procedure stop. The index is the first change of 11.B.
- **PC-2.** For a version where API dispatch has started, a portal upload of its File B is not allowed (procedure). Once the index is live, an import row for an order with a live API row is refused and listed for review (ONE-12). For a version whose File B was uploaded to the portal, API dispatch must not be started (procedure). LSC cannot detect this until R-13.
- **PC-3.** *(Replaced in the sixth round, O-36.)* No operator imports File B results in the transition. If any service authorization in a tenant delegates `shipments.dispatch`, then either that tenant pauses the manual import, or the scope is withdrawn by the shop. This is a decision for O-36; until it is decided, the risk stands as TR-3.
- **PC-4.** Tests use only simulated carriers. A real carrier account is never used in the transition tests (ADR-010; `forbid_simulated_in_production` and the existing simulator guards).
- **PC-5.** R-13 is switched on only after O-20, O-22 and the anti-duplicate tests (ONE-01 … ONE-30, ROL, STP) pass. Existing versions keep a NULL channel and their rows; nothing is converted.

#### Open points after the fifth round
| ID | Point | Needed |
|---|---|---|
| O-34 | O-32 "no breach of separation of duties with the resolver role": mutual exclusion of the two roles per member (proposed, enforceable at assignment) or per-case SoD only | Founder Decision (sixth round): mutual exclusion, use case and database (unique index) |
| O-35 | Whether self-revocation needs step-up TOTP. It only removes rights; proposed: no step-up, but audited | Founder Decision (sixth round): self-revocation without step-up; O-38 |
| O-36 | TR-3 / PC-3: the transition import is open to operators with the delegable `shipments.dispatch`. Accept the risk with a procedure rule, refuse operator actors in the old import (a code change in the transition), or pause the import in affected tenants | Founder Decision (sixth round): backend operator block in the old import; tenants with delegated `shipments.dispatch` pause until then; O-39 |

Still OPEN:
- O-01, O-03, O-06, O-07, O-08, O-09, O-12, O-14, O-20, O-22, O-26, O-28;
- the mechanisms of every decided O-point until its tests pass;
- T-1 … T-11 where not settled.

### Founder decisions on O-34, O-35, O-36 (2026-11-29, sixth round)
Each row is a **Founder Decision**. Nothing is granted, built or changed in code or data. The pause condition of O-36 is a procedure that applies now; **nothing in the system enforces it**.

| ID | Founder Decision |
|---|---|
| O-34 | One member never holds both `carrier_file_submitter` and `carrier_reconciliation_resolver`. Checked at assignment: holding the File B role refuses the resolver role, and the reverse. Checked in the use case and in the database. Two concurrent grant requests are handled safely. Switching roles means revoking the old one first, then granting the new one. Nothing is converted automatically |
| O-35 | A member may revoke their own dedicated role without step-up TOTP. Conditions: a valid session; only the caller's own role; never another member's role through this function; full audit; operations in progress are not disturbed (the designed locking stays); no self-regrant; assignment history and business history are not erased |
| O-36 | The old File B result import refuses operators in code, even with the delegated scope `shipments.dispatch`: checked on the backend (identity and scope), not only hidden or blocked in the interface; a direct API call by an operator is refused; the refusal is audited. A tenant user imports only with a valid permission and when PC-1 … PC-5 are met. Tested through the API and the interface. **Until the backend block is deployed and its tests pass, tenants with an operator authorized for `shipments.dispatch` pause the File B result import.** Tenants without that scope do not need to stop, if the other pause conditions are met |

**Check of the current code (read-only, 2026-11-29):**
- **Operator identity** is known on the server: `auth.actor.kind === 'operator'` is set by `asOperator` (`authenticate-request.ts:59–97`).
- **The import does not check it.** The route requires only `shipments.dispatch` (`dispatch.controller.ts:72–77`), and `result-import.ts` never looks at the actor. An operator whose assignment, operator role (`ops_shop_manager`, `0010_central_operations.sql:67`) and shop authorization all include `shipments.dispatch` can import today.
- **A refusal audit needs its own write.** Operator requests are already audited as `ops.request` (`authenticate-request.ts:86–95`), but only after the permission check passes, and it says nothing about a refusal. The refusal needs `carrier.import_refused`, written in its own transaction.
- **There is no interface for the import today.** The web app has no File B result-import page, button or BFF route; only the generated API types mention the endpoint (`apps/web/src/lib/api-types.ts:1463`). The batch page shows only the dispatch panel (`apps/web/src/app/app/batches/[id]/page.tsx:161–162`). So the interface test is: no import control or BFF route reaches the endpoint for an operator, and any import UI added later is tested for it.
- **Local database (read-only `SELECT`, 2026-11-29):** `lsc_dev` has 0 service authorizations and 0 result imports. No tenant there needs pausing. This says nothing about any other environment; none is deployed.

#### O-34 — Mutual exclusion
- **Database (proposal).**
  - `tenant_member_roles` gets a column `exclusive_group`, set only by a `BEFORE INSERT OR UPDATE` trigger from the role's code (both dedicated roles → `'carrier_duty'`, every other role → NULL); a supplied value is overwritten.
  - `UNIQUE (tenant_id, membership_id, exclusive_group) WHERE exclusive_group IS NOT NULL`.
  - A unique index, not a "check then insert" trigger: two concurrent inserts cannot both succeed under any isolation level.
- **Use case.** `GrantMemberRole` holds the tenant role lock exclusively, checks the other role first and refuses `ROLE_CONFLICT`; a unique violation from a race maps to the same answer.
- **The two permissions stay in the two roles only (follows from O-24).** A custom role holding either permission would bypass the exclusion, so a trigger on `role_permissions` refuses the two permissions on any other role.
- **`SetMemberRoles` must not delete the dedicated roles.** Today it deletes every row of the member and re-inserts the list (`pg-members.repository.ts:77–87`). The O-20 change must leave the two dedicated rows untouched, not only refuse them in the request.
- **Switching** is two audited calls: revoke, then grant. Between them the member holds neither.

#### O-35 — Self-revocation without step-up
- **Route:** self-scoped; it takes the role code only, never a member id, so it cannot target anyone else. It accepts only the two dedicated roles.
- **Locking:** it takes the tenant role lock exclusively, so it waits for a running resolution or File B start, which hold it shared (O-21, O-33).
- **History:** the audit record `membership.role_revoked` (actor = member, role, time) and every earlier audit and dispatch record stay.
- **Open:** whether a restricted (not yet TOTP-enrolled) session counts as a valid session (O-38).

#### O-36 — Operator block and the transition
- **Code (when implemented):** the import use case refuses `auth.actor.kind === 'operator'` with `403 OPERATOR_NOT_ALLOWED` before reading or writing anything, and records `carrier.import_refused` (operator, assignment, version, time) in its own transaction.
- **Interpretation of "tenant with an operator authorized" (to confirm):** any tenant with a service authorization that is `active`, not past `valid_until`, and whose scopes include `shipments.dispatch`, whether or not an assignment exists yet. An assignment can be added at any time without a new action by the shop.
- **How to find them (read-only), before every import until the block ships** — a new authorization can appear at any time:
```sql
SELECT t.slug, a.id, a.valid_from, a.valid_until
  FROM service_authorizations a JOIN tenants t ON t.id = a.tenant_id
 WHERE a.status = 'active' AND a.valid_until > now() AND 'shipments.dispatch' = ANY(a.scopes);
```
- **PC-3 (replaces the fifth-round text).** A tenant returned by the query does not import File B results until the operator block is deployed and OPR-04 … OPR-07 and TRN-05 pass. The pause is a written procedure: no code or database rule stops anyone today. It covers every importer of that tenant, shop staff included.
- **How PC-1 … PC-5 apply to a tenant user's import (reading, to confirm):**

| Condition | Applies to | Enforced by |
|---|---|---|
| PC-1 (no File B plus API for one livestream until the per-order index) | each import | procedure only, until D2.2 is deployed |
| PC-2 (no mixing within one version) | each import | procedure only; LSC cannot see a portal upload |
| PC-3 (paused tenants) | each import | procedure until the operator block ships |
| PC-4 (simulated carriers in tests) | testing | simulator guards |
| PC-5 (switch-on gate for R-13) | switching R-13 on | CI gate (TRN-06); it does not block today's import |

- **Not covered by O-36:** an operator with the same delegated scope can still start an **API dispatch** and resolve shipment exceptions and follow-ups. O-36 blocks only the result import. PC-1 and PC-2 apply to operator dispatches too.
- **TR-3** stays open until the block ships; then it is closed.

**Consistency check:**
| Earlier decision | Result |
|---|---|
| O-13 (separation of duties per case) | Unchanged and still needed. O-34 does not replace it: a member who started a File B submission, then revoked the File B role and received the resolver role, is still refused for that case (ONE-31) |
| O-19 (no operator delegation of the two permissions) | Consistent. O-36 additionally blocks operators from an old, still delegable permission's import path. `shipments.dispatch` stays delegable |
| O-25 (no bypass) | O-34 narrows the pool: a `shop_manager` holding the File B role cannot be resolver without first revoking it. A shop with one owner and one manager who submits File B has no resolver until the manager switches roles, and then O-13 still refuses cases they submitted |
| O-29, O-31 (only `shop_owner` grants) | Unchanged. After a revocation, only a `shop_owner` can grant again, and never to themselves |
| O-32 (recipient eligibility) | The O-34 reading (a), mutual exclusion, is now decided |
| O-33 (self-revocation) | Confirmed; O-35 adds "no step-up" and answers its open question |

#### Open points after the sixth round
| ID | Point | Needed |
|---|---|---|
| O-37 | A `carrier_file_submitter` who later loses `order_staff`/`shop_manager`: re-check eligibility at the File B start (as O-21 does for resolvers), or let the role stand | Founder Decision (seventh round): all conditions re-checked at the File B start; refuse and audit; no automatic revocation; O-41 |
| O-38 | Self-revocation with a restricted token (privileged, TOTP not yet enrolled, e.g. an `order_staff` just given the File B role): allow it (`MfaEnrollmentAllowed`) or require enrolment first | Founder Decision (seventh round): restricted token may revoke only the own dedicated role; risk RK-1 |
| O-39 | A platform operator who also has a direct membership of the shop acts as a shop user, so the operator block does not see them. Accept, or also refuse users listed in `platform_operators` | Founder Decision (seventh round): dual operator/member refused; uncertain identity refused; O-40, O-42 |

Still OPEN:
- O-01, O-03, O-06, O-07, O-08, O-09, O-12, O-14, O-20, O-22, O-26, O-28;
- the mechanisms of every decided O-point until its tests pass;
- T-1 … T-11 where not settled.

### Founder decisions on O-37, O-38, O-39 (2026-11-29, seventh round)
Each row is a **Founder Decision**. Nothing is granted, revoked, built or changed in code or data.

| ID | Founder Decision |
|---|---|
| O-37 | Eligibility is re-checked at the moment a File B submission starts, not only at assignment. The actor must at the same time: hold `carrier_file_submitter`; still hold `order_staff` or `shop_manager`; have TOTP enrolled and pass the O-22 step-up; not hold `carrier_reconciliation_resolver` (O-34); and meet every separation-of-duties condition of that submission. A lost base role refuses the action and is audited. The dedicated role is not revoked automatically |
| O-38 | A member may revoke their own dedicated role even without TOTP enrolled, with the restricted token. This exception exists only for the act of reducing rights: a valid authenticated session is required (a restricted one included); only the caller's own dedicated role; no grant, assignment or change of anyone else's roles; the restricted token reaches no other privileged business operation; full audit; the designed lock is not skipped, so the revocation waits for a running operation; no self-regrant |
| O-39 | A person who has both an effective operator delegation of `shipments.dispatch` on a tenant and a direct membership of that tenant does not import File B results. Checked on the backend, not by account type or interface; the person is identified by a stable internal identifier, not by email or login name only; the scope and state of the delegation are checked at import time; adding the person as a shop member does not get around the pause; **if it cannot be determined with certainty whether two identities are the same person, the import is refused and the reason recorded — they are never assumed to be different people** |

**Check of the current code (read-only, 2026-11-29):**
- **Identity.** A person exists only as a `users` row (`id`, global), with `email` unique case-insensitively (`0001_foundation.sql:22–34`). Operators (`platform_operators.user_id`) and members (`user_id`) point to the same table. So **one account** with both capacities is recognised with certainty by `users.id`.
- **Two accounts of one person cannot be recognised.** Nothing links two `users` rows to one person: no person record, no verified legal identity.
- **The operator block of O-36 alone would miss the dual case.** The operator path is taken only when the requested shop differs from the session's own tenant (`authenticate-request.ts:47–48`). A person logged in to the shop as a member is `actor.kind = 'user'`.
- **Effective delegation** is computed by `auth_operator_access` (`0010_central_operations.sql:147–164`), which also needs the session's home membership in the platform tenant. O-39 needs a check by user and shop, independent of how the session was opened. `lsc_app` sees only its own `platform_operators` row (`0010:139–141`), so a new `SECURITY DEFINER` function is needed.
- **Restricted token.** A restricted session is refused on every route not marked `MfaEnrollmentAllowed` (`authenticate-request.ts:50–51`); today only authentication routes carry the mark (`auth.controller.ts:68–99`). Membership, tenant and user status are still checked first (`:43–45`).
- **Memberships** are created only by provisioning and the seed (`tenancy/infrastructure/provisioning.ts:25`); there is no API that adds a member.

#### O-37 — Checks at the File B start
- Order in the action transaction: step-up (first, O-28); tenant role lock in shared mode (O-21); dedicated role; base role; no resolver role; separation of duties of the submission.
- Refusals: `FILE_B_NOT_ELIGIBLE`, `ROLE_CONFLICT`, `STEP_UP_REQUIRED`, `SEPARATION_OF_DUTIES`; each is audited as `carrier.file_b_start_refused` in its own transaction, because the action transaction rolls back. A rolled-back action does not consume the TOTP step (STP-03).
- **No separation-of-duties rule is defined for starting a File B submission.** O-13 governs who resolves; SoD-2 governs who approves. What must hold for the starter is open (O-41). Nothing is invented here.
- This applies to the R-13 action. The transition import has no "start" step, so O-37 does not change it.

#### O-38 — Restricted-token self-revocation
- Only the self-revocation route is added to the `MfaEnrollmentAllowed` set. It takes a dedicated role code and nothing else (O-35), is self-scoped and requires no permission.
- A test enumerates every route marked `MfaEnrollmentAllowed`, so that no business route can be added silently.
- It takes the tenant role lock exclusively and waits for running operations (O-33).

#### O-39 — Who may import
- *(Superseded by the eighth round, O-42.)* **The check (proposal):** inside the import transaction, a `SECURITY DEFINER` function answers for the shop: which users have an effective operator delegation of `shipments.dispatch` now — operator active, assignment active and in validity, authorization active and in validity with that scope, operator role holding that permission. The home-tenant membership condition of `auth_operator_access` is deliberately left out, which refuses more, not less (O-42).
- **Outcome by case:**

| Importer | Shop has an effective delegated operator? | Outcome |
|---|---|---|
| Operator account (operator path) | yes | refused, `OPERATOR_NOT_ALLOWED` (O-36) |
| One account that is both operator and member | yes, the importer is that operator | refused, `OPERATOR_NOT_ALLOWED` |
| A different account, member only | yes | refused, `IDENTITY_UNVERIFIED`: LSC cannot determine that this account and the operator are different persons |
| Member | no | allowed, with `shipments.dispatch` and the pause conditions |

- Every refusal writes `carrier.import_refused` with the reason, in its own transaction.
- Email or login name is never used to decide that two accounts differ.
- **Consequence of the decision as written, with today's identity model:** in a shop with an effective delegated operator, **no one can import**, shop staff included, even after the operator block ships. The pause therefore does not end for those shops until the delegation ends or a person-identity mechanism exists (O-40).

**Effect on earlier rules:**
| Rule | Effect |
|---|---|
| PC-1, PC-2 | Unchanged. The import block does not stop an operator, or a dual person, from starting an API dispatch |
| PC-3 | Unchanged for now. It lifts for a shop only when the O-36/O-39 block is deployed and OPR-04 … OPR-11 and TRN-05 pass, and the shop has no effective delegated operator (or O-40 provides another way) |
| PC-4, PC-5 | Unchanged |
| O-36 | Its "a tenant user imports with a valid permission" now also needs: no effective delegated operator in the shop, unless O-40 decides otherwise |
| O-13 | Unchanged text, but its separation of duties compares `users.id`: one person with two accounts passes it (RK-2) |
| O-19 | Consistent: operators gain nothing |
| O-25 | Unchanged; more paths end with nobody eligible |
| O-34 | Unchanged; it is per membership, so two accounts of one person could hold one dedicated role each (RK-2) |
| O-35 | Extended by O-38 to restricted sessions |

**New risks:**
| # | Risk | State |
|---|---|---|
| RK-1 | A restricted session needs only the password. Someone with a stolen password can strip a member's dedicated roles: the file submitter or the only resolver. Rights are only reduced, the act is audited, and a `shop_owner` can grant again | Accepted by O-38; the audit record and a notice to the owner are proposed |
| RK-2 | One person with two accounts is not detected by any separation of duties (O-13, SoD-2, D3 payment rejection) or by O-34 | Open (O-40). O-39's "refuse when uncertain" is applied to the File B import only; no other rule is changed |
| RK-3 | O-39 stops File B import for whole shops that delegate dispatch | Open (O-40) |
| RK-4 | A delegation granted between the check and the commit of an import is not seen. The window is one transaction | Accept, or lock the shop's authorizations during the import (O-42) |
| RK-5 | An assignment can be ended, the import done, and the assignment created again. "Effective at import time" allows it; each change is audited | Accept, or add a cooling-off period (O-42) |

#### Open points after the seventh round
| ID | Point | Needed |
|---|---|---|
| O-40 | How certainty about persons is obtained. Options: accept that shops with an effective delegated operator cannot import File B results until the delegation ends; or design a verified person-identity record linking accounts (its own ADR). Also whether the same rule should extend to the other separation-of-duties checks | Founder Decision (eighth round): block accepted; no account linking; File B import only; other SoD stays on `users.id` |
| O-41 | Which separation-of-duties conditions bind the user who starts a File B submission (for example: not the approver of the version, not its generator), or none | Founder Decision (eighth round): starter ≠ version creator and ≠ approver, plus O-37 and O-34; no exception; O-43, O-44 |
| O-42 | Details of "effective delegation": leave out the platform home-membership condition (proposed); accept or close RK-4 and RK-5 | Founder Decision (eighth round): effective = active and unexpired, shop-wide; serialised with grant and revoke; no cooling-off; mechanism unproven |

Still OPEN:
- O-01, O-03, O-06, O-07, O-08, O-09, O-12, O-14, O-20, O-22, O-26, O-28;
- the mechanisms of every decided O-point until its tests pass;
- T-1 … T-11 where not settled.

### Founder decisions on O-40, O-41, O-42 (2026-11-29, eighth round)
Each row is a **Founder Decision**. Recording it proves nothing: every mechanism below is a proposal until its tests pass. Nothing is built or changed in code, schema, data or permissions.

| ID | Founder Decision |
|---|---|
| O-40 | Accepted: while a shop has any effective `shipments.dispatch` delegation to operators, nobody imports File B results, shop members using another account included. No account-linking mechanism is built in the current scope; solving it needs its own ADR (linked identity, verification, security, privacy). The block applies to the File B result import only and is not extended to other separation-of-duties checks. Those checks stay based on `users.id`; the risk that one person with several accounts passes some of them is recorded and needs a separate decision |
| O-41 | The user who starts a File B submission differs from the creator of the export version and from the approver of the batch; meets all of O-37 (dedicated role, base role `order_staff` or `shop_manager`, TOTP and step-up, the other separation-of-duties conditions); does not hold `carrier_reconciliation_resolver` (O-34). The backend checks at the moment of starting. With no eligible independent person, the start is refused; a shop with few staff gets no self-approval or self-submission exception |
| O-42 | The check covers every effective `shipments.dispatch` authorization of the shop, whether or not the authorized person is also a member of the platform tenant. An authorization is effective when its status is active and it has not reached its expiry; revoked or expired ones are not. It is checked when the import is processed, and the import is allowed only if none is effective. Grant, revocation, renewal and import are locked or serialised: either the import completes before the change, or the change completes first and the import is refused; never both passing. No waiting period after revocation: once no authorization is effective the shop may import; granting again restores the block. Every grant, revocation and re-grant has a reason, an actor and a full audit record; no intermediate state or concurrent operation may bypass the check |

**Check of the current code (read-only, 2026-11-29):**
- **Authorization writes.** There are two: `GrantServiceAuthorization` (insert) and `RevokeServiceAuthorization` (`operations/application/use-cases.ts:17–83`). **There is no renewal operation**: extending means a new grant.
- **No reason is recorded.** Neither route takes a reason, and the table has no column for one. The grant audit holds scopes, expiry and terms version; the revocation audit holds no data (`use-cases.ts:35–42, 76–77`).
- **No serialisation.** Neither write takes a lock. `lsc_app` may update every column of `service_authorizations` (`0010_central_operations.sql:137`), so at database level a revoked row could be set active again.
- **Expiry is not an operation.** An authorization stops being effective by time; no actor and no audit record exist for that moment.
- **The import is one transaction** (`result-import.ts:47`); the uploaded file is stored inside it, after the checks (`:114`).
- **Creator of a version.** `order_export_versions.generated_by` is nullable (`0022_exports.sql:36`). The worker generates with no user (`worker.ts:44–46, 69, 77`): version 1 after consolidation, and every automatic regeneration, have `generated_by = NULL`.
- **Approver.** `approval_decisions.approved_by` is `NOT NULL` (`0024_approvals.sql:49`). The existing approval SoD waiver (`approval.ts:84–88`) can let the generator approve.

#### O-40 and O-42 — Effective delegation and the import
- **Definition used.** `EXISTS (service_authorizations: status = 'active' AND valid_until > clock_timestamp() AND 'shipments.dispatch' = ANY(scopes))` for the shop.
  - No operator assignment, operator role or platform membership is looked at.
  - A **future-dated** authorization (`valid_from` later than now) counts, because the decision's definition does not use `valid_from`.
  - An authorization with no operator assigned yet counts.
- **Consequence.** Time alone can only turn "blocked" into "allowed" (expiry). Only a write can introduce a block, and every write is serialised below.
- **This supersedes the seventh-round design:** no per-user function and no assignment or role conditions. The seventh-round case table stays for the two reason codes: operator actor or a user with an operator assignment → `OPERATOR_NOT_ALLOWED`; any other account while a delegation is effective → `IDENTITY_UNVERIFIED`.
- **Serialisation (proposal, not proven).**
  - A transaction-level advisory lock keyed by the shop.
  - A trigger on every insert, update and delete of `service_authorizations` takes it **exclusively**, so any writer is covered, not only the two use cases.
  - The import takes it **shared** as its first statement, then reads the authorizations. Under `READ COMMITTED` that read happens after the lock and sees every committed change.
  - A trigger on `carrier_result_imports` takes the same lock shared and re-checks, as the database backstop.
  - The operator block of O-36 stays.
- **Order of outcomes.** Import first: the grant waits for the import to commit. Grant first: the import waits, then sees it and is refused. Never both.
- **No cooling-off.** After the last authorization is revoked or expires, the next import is allowed. A new grant blocks again.
- **Reason, actor and audit.**
  - Grant and revoke require a reason; this changes both routes.
  - A grant after a revocation is audited as a re-grant, naming the earlier authorization.
  - A trigger refuses re-activating a revoked row and extending `valid_until` outside a new grant.
  - Existing rows get no invented reason.
- **Refusals** are audited as `carrier.import_refused` with the reason, in their own transaction.

#### O-41 — Starting a File B submission
- **Checks at the start**, in addition to O-37:
  - actor `users.id` ≠ the version's `generated_by` → otherwise `SEPARATION_OF_DUTIES`;
  - *(replaced by the ninth round, O-44: every decider in scope)* actor `users.id` ≠ the approver of the version's effective decision (O-44);
  - no resolver role (`ROLE_CONFLICT`).
- **The approval SoD waiver does not apply here.** No waiver of any kind lets the creator or the approver start.
- **No eligible person:** refused (`NO_ELIGIBLE_SUBMITTER`); the version keeps no channel; no bypass for small shops.
- **Database backstop (proposal):** the write that sets the channel `FILE_B` and the placeholder rows is refused when the acting user (`app_current_user()`) is the generator or the approver.
- **Staffing consequence.** The approver and the starter are always two different people. When a person generated the version, the starter must be neither the generator nor the approver. The later resolver must also differ from the starter (O-13).
- **The transition import has no start step**, so O-41 does not apply to it.

**Effect on earlier rules:**
| Rule | Effect |
|---|---|
| O-39, seventh round | Confirmed and widened: the block depends on the shop's authorizations alone |
| O-40 as open point | Closed by decision. RK-3 is accepted. RK-2 remains, recorded, outside this scope |
| RK-4 | Addressed by the serialisation design; unproven until OPR-15 passes |
| RK-5 (end an assignment, import, assign again) | Closed: assignments no longer matter. Revoking the authorization and granting it again remains possible by decision, and is audited |
| PC-3 | The pause query is unchanged and now matches the definition. After the block ships, a shop with an effective authorization **stays** blocked; it is no longer a temporary pause for that shop |
| PC-1, PC-2, PC-4, PC-5 | Unchanged |
| O-19, O-36 | Consistent |
| O-13, SoD-2, D3 | Unchanged; still compare `users.id` |
| O-25 | Unchanged; O-41 adds a case where nobody may start a File B submission |

#### Open points after the eighth round
| ID | Point | Needed |
|---|---|---|
| O-43 | Versions generated by the system have no creator (`generated_by = NULL`), which is the normal case for version 1. Options: no creator rule applies to them (the approver rule still does); treat the user who ran the manual consolidation or ended the livestream as the creator; or refuse File B for such versions until a person regenerates them | Founder Decision (ninth round): no creator rule when `generated_by` is NULL; no substitute creator |
| O-44 | "The approver": the approver of the version's effective decision (proposed), or everyone who ever recorded a decision on that version | Founder Decision (ninth round): every decider of the version, not only the effective one; history preserved; scope = the batch (O-45) |

Still OPEN:
- O-01, O-03, O-06, O-07, O-08, O-09, O-12, O-14, O-20, O-22, O-26, O-28;
- the mechanisms of every decided O-point, O-40 … O-42 included, until their tests pass;
- T-1 … T-11 where not settled.

### Founder decisions on O-43, O-44 (2026-11-29, ninth round)
Each row is a **Founder Decision**. Recording it, or specifying its tests, proves nothing. Nothing is built or changed in code, schema, data or permissions.

| ID | Founder Decision |
|---|---|
| O-43 | For a version with `generated_by IS NULL`, the only separation of duties concerns its deciders: the File B starter need not differ from a creator; they must still differ from everyone who decided on the version (O-44) and meet O-37, O-40, O-41 and O-42. The person who ran consolidation or ended the livestream, and the worker, are not substitute creators. A version need not be regenerated to obtain a creator, and no creator is assigned to a system-generated version |
| O-44 | The File B starter differs from everyone who ever made an approval or rejection decision on that export version: approvers, rejecters, and those whose decision was later superseded, revoked or no longer effective — not only the effective decision. People who only viewed, opened a page or did something that produces no decision are not counted. Decision history is preserved, never deleted or overwritten so that the basis of the check is lost. The backend checks at the File B start |

**Check of the current schema (read-only, 2026-11-29):**
- **One decision per version.** `UNIQUE (tenant_id, export_version_id)` on `approval_decisions`: "a new decision needs a new version" (`0024_approvals.sql`).
- **Decisions are not edited.** A later change adds a row to `approval_invalidations` and never edits the decision. The invalidation records a cause and no user, so it is not an approval or rejection decision.
- **History protection.** `lsc_app` has only `SELECT` and `INSERT` on `approval_decisions`, `approval_items` and `approval_invalidations`. No trigger forbids `UPDATE` or `DELETE` by the table owner.
- **Deciders are `users.id`** (`approved_by NOT NULL`), shop users and operators alike.
- **A rejected or invalidated version cannot be submitted** (`submission-gate.ts`, `layerOne`).

**What this means for O-44 — read before accepting:**
- Read strictly per version, "everyone who ever decided on that version" is **at most one person**: the one decision of the version.
- A decision that was "superseded" or "revoked", and a rejection of the whole version, belong to a version that can no longer be submitted. So on the same version those two clauses add nothing: the start is already refused for another reason.
- They have an effect only if the check also covers **earlier versions of the same batch**: someone who rejected version 1, or approved it before it went stale, would then be refused on version 2.
- The decision's words say "that export version". The two readings are not the same, so this is **not** settled here: O-45.

#### Design (proposal, unproven)
- The predicate is written over **the set** of decisions, never "the effective one": no `approved_by` of any decision row in the scope equals the actor. The scope (version or batch) follows O-45.
- It runs in the start transaction, in the use case and in the database backstop of O-41, which now compares against that set instead of one approver.
- `generated_by IS NULL`: the creator comparison is skipped; nothing is substituted. The approval SoD waiver changes neither rule.
- History: a trigger refusing `UPDATE` and `DELETE` on the three decision tables, for every role, is proposed, because grants alone protect only against the application role.
- The predicate is tested on its own, with fixture history, so that a refusal for version status cannot hide a missing separation-of-duties check.

**Effect on earlier rules:**
| Rule | Effect |
|---|---|
| O-41 | "Approver of the effective decision" in its design is replaced by every decider in scope. The creator rule applies only when `generated_by` is set |
| O-37, O-40, O-42 | Unchanged, still required |
| O-13 | Unchanged |
| O-25 | Unchanged. A wider scope under O-45 would leave fewer eligible starters |
| SoD-2 (approval) | Unchanged: it already ignores a NULL creator (`approval.ts:84–88`) |
| Transition import | Unchanged: it has no start step |

**New risk:**
| # | Risk | State |
|---|---|---|
| RK-6 | For a system-generated version, the person who ran the consolidation or caused the regeneration by editing an order may start the File B submission. Under a per-version scope, so may someone who rejected or approved an earlier version of the batch | The first part is accepted by O-43; the second depends on O-45 |

#### Open points after the ninth round
| ID | Point | Needed |
|---|---|---|
| O-45 | Scope of O-44: the submitted version only (literal wording; the superseded and rejection clauses then have no effect), or every version of the same batch (stricter; gives those clauses their effect; proposed) | Founder Decision (tenth round): every decider on every version of the same `export_batch_id`; risk RK-7 |

Still OPEN:
- O-01, O-03, O-06, O-07, O-08, O-09, O-12, O-14, O-20, O-22, O-26, O-28;
- the mechanisms of every decided O-point, O-40 … O-44 included, until their tests pass;
- T-1 … T-11 where not settled.

### Founder decision on O-45 (2026-11-29, tenth round)
**Founder Decision O-45.** The File B starter differs from everyone who ever made an approval or rejection decision on **any version of the same export batch** (`export_batch_id`), not only the submitted version:
1. current decisions, decisions on earlier versions, and decisions superseded, revoked or no longer effective all count;
2. people who only viewed, or did something that records no approval or rejection decision, do not count;
3. decision history is preserved, never deleted or overwritten;
4. a version with `generated_by IS NULL` still follows O-43;
5. with no eligible person the start is refused, with no exception for a shop with few staff;
6. the backend checks the whole decision history at the File B start.

Recording the decision and its tests proves nothing; the mechanism below is a proposal.

#### Design (proposal, unproven)
- **Predicate:** no row of `approval_decisions` with this `export_batch_id` has `approved_by` equal to the actor. `approved_by` holds the decider for approvals and rejections alike.
- **The batch of a decision is reliable:** `approval_decisions_guard` refuses a decision whose `export_batch_id` is not the version's batch (`0024_approvals.sql`).
- **Concurrency:** `DecideApproval` locks the batch row before the version (`approvals.ts:81–87`). The File B start takes the same batch lock before reading the history, so a decision cannot be added between the check and the start. Lock order with the other locks of the start (O-28, O-37) is part of the proof.
- **Database backstop** of O-41: the same predicate over the batch.
- **History:** the trigger proposed in the ninth round (no `UPDATE`, no `DELETE` on the decision tables).
- This settles the scope left open in the ninth round: the clauses of O-44 about superseded decisions and rejections now have an effect.

**Effect on earlier rules:**
| Rule | Effect |
|---|---|
| O-44 | Scope is the batch |
| O-43 | Unchanged |
| O-41 | "Every decider in scope" means every decider of the batch |
| O-25 | Unchanged; more starts may end with nobody eligible |
| SoD-2 (approval), O-13 | Unchanged |

**Risks:**
| # | Risk | State |
|---|---|---|
| RK-6 | Narrowed: only the first part remains (the person who ran consolidation or caused a regeneration may start, by O-43). Someone who decided on an earlier version of the batch is now refused | Accepted by O-43 |
| RK-7 | The rule stops at the batch. A MANUAL consolidation creates a **new batch** (`versions.ts:131–135`) that may hold the same orders; someone who approved or rejected the old batch may start the File B submission of the new one. The per-order index still prevents a second live submission of an order | Not covered by O-45; a change needs a founder decision |
| RK-8 | The pool of eligible starters shrinks as a batch is regenerated and decided by more people; a small shop can reach a batch nobody may submit by File B. API dispatch, which has no such rule, stays possible if no File B channel was set | Accepted by O-45 item 5 |

#### Open points after the tenth round
No O-point is waiting for a founder decision. Still OPEN:
- O-01, O-03, O-06, O-07, O-08, O-09, O-12, O-14, O-20, O-22, O-28 (design or proof);
- O-26 (counsel);
- the mechanisms of every decided O-point, O-40 … O-45 included, until their tests pass;
- T-1, T-2, T-9 and T-11 still ask for a founder choice or confirmation; the other T points need proof or counsel.

## Unresolved technical points
| ID | Point |
|---|---|
| T-1 | The manual-confirm permission: name (e.g. `orders.confirm`), whether it is privileged, and which roles get it. Today manual confirm uses `orders.manage`, held by shop_owner, shop_admin, shop_manager, order_staff and customer_service |
| T-2 | Confirm the reading of OPEN-3: content edits of a CONFIRMED but not yet submitted order stay allowed, with re-snapshot and re-approval; only the status change back needs a change request |
| T-3 | Prove by a concurrency test that the batch → version → orders lock order cannot deadlock with order edits, payments, consolidation and `MarkStaleVersions` (CNF-10, CNF-14). A real risk was found with consolidation (R-05) |
| T-4 | OPEN-9 "if identifiable": the current code always records the importer as `recorded_by`. Confirm that no other import or system path creates payments without a user |
| T-5 | The `content_version` backfill runs inside the migration on populated databases: measure its duration on the restore-drill dataset (BKP-01 size; CV-10). `lsc_dev` has 4 orders, so it gives no useful figure |
| T-6 | The exact `orders` columns that make up "content". Derived in R-01: `ship_address_id`, `ship_address_enc`, `ship_province_code`, `ship_ward_code`, `ship_phone_hmac`, `shipping_fee`, `order_discount`, `notes`, and `status` when it becomes CANCELLED. Not content: `status` DRAFT → CONFIRMED, `version`, `updated_at`, `exception_codes` (never written by code), `cancel_reason` and `cancelled_at` (they change together with CANCELLED). To be reviewed by the founder |
| T-7 | Settled for LSC data: `CHECK ((status = 'SUCCEEDED') = (waybill IS NOT NULL))` (`0027:38`) forbids a waybill on any other status, and FAILED_FINAL is terminal (trigger, `0027:60–62`). Still open at the carrier: R-12 |
| T-8 | The adapter contract for non-retryable `FAILED`: a real adapter (8.7) must map any "may have been created" answer to UNKNOWN, never to a non-retryable FAILED |
| T-9 | `CANCEL_AFTER_SUBMISSION`: when the order becomes CANCELLED (at approval, or when the portal cancellation is recorded), and what happens to the shipment row and the lock |
| T-10 | The retention, anonymisation and erasure policy (OPEN-8): periods and the list of fields kept for reconciliation and proof need counsel (Phase 10 Part B) |
| T-11 | A review item resolved after submission: which change-request content it creates (a new line on a shipped order is a new parcel, not a change). A separate flow may be needed |

## Verification
The tests are specified in [TEST_STRATEGY §2.6](../../TEST_STRATEGY.md) (📝 until written) and must pass in CI before this ADR is accepted:
- **D1:** CV-01 … CV-19 and CNF-01 … CNF-23.
- **D2:** ONE-01 … ONE-48, ROL-01 … ROL-28, STP-01 … STP-08, TRN-01 … TRN-07, OPR-01 … OPR-18, LCK-01 … LCK-19, CHG-01 … CHG-08, RVW-01 … RVW-04; the existing SHP-01/02 and APR-05 unchanged.
- **D3:** SOD-R01 … SOD-R08; the existing PAY-03, PAY-05, PAY-07 and REC-05 unchanged.
