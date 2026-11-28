import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AiProviders } from "../src/modules/ai/application/ports";
import type { BoundAiProviders } from "../src/modules/ai/infrastructure/providers";
import { AutoSendMessage } from "../src/modules/messaging/application/messaging";
import { MessageChannels } from "../src/modules/messaging/application/ports";
import type { BoundMessageChannels } from "../src/modules/messaging/infrastructure/channels";
import {
  checkTemplate,
  consentAllows,
  formatVnd,
  render,
  sameVariables,
} from "../src/modules/messaging/domain/templates";
import {
  adminPool,
  bearer,
  createHarness,
  login,
  type Harness,
} from "./support/harness";
import { createWorld, type World } from "./support/world";

describe("message templates (pure, FR-MSG-1)", () => {
  it("MSG-01 only known variables; rendering fills every one or refuses; money is formatted from its decimal string", () => {
    expect(
      checkTemplate("Chào {{ten_khach}}, đơn {{ma_don}} thu {{tien_cod}}"),
    ).toEqual({ ok: true, variables: ["ten_khach", "ma_don", "tien_cod"] });
    expect(checkTemplate("Chào {{ten_khach}}, số tài khoản {{stk}}")).toEqual({
      ok: false,
      code: "UNKNOWN_VARIABLE",
      detail: ["stk"],
    });
    expect(checkTemplate("   ").ok).toBe(false);
    expect(
      render("Chào {{ten_khach}}, COD {{tien_cod}}", { ten_khach: "Lan" }),
    ).toEqual({ ok: false, code: "MISSING_VALUE", detail: ["tien_cod"] });
    expect(render("Chào {{ ten_khach }}!", { ten_khach: "Lan" })).toEqual({
      ok: true,
      text: "Chào Lan!",
    });
    expect([formatVnd("0"), formatVnd("30000"), formatVnd("1250000")]).toEqual([
      "0 ₫",
      "30.000 ₫",
      "1.250.000 ₫",
    ]);
    expect(
      sameVariables(
        "Chào {{ten_khach}} đơn {{ma_don}}",
        "Dạ {{ten_khach}} ơi, đơn {{ma_don}} nha",
      ),
    ).toBe(true);
    expect(
      sameVariables("Chào {{ten_khach}} đơn {{ma_don}}", "Dạ {{ten_khach}} ơi"),
    ).toBe(false); // dropped one
    expect(
      sameVariables("Chào {{ten_khach}}", "Dạ {{ten_khach}}, COD {{tien_cod}}"),
    ).toBe(false); // added one
  });
  it("MSG-02 consent: the latest record for the purpose and channel wins; none means no", () => {
    const at = (m: number) => new Date(2026, 10, 1, 10, m);
    const recs = [
      {
        purpose: "ORDER_UPDATES",
        channel: "ZALO",
        action: "GRANTED" as const,
        recordedAt: at(1),
      },
      {
        purpose: "ORDER_UPDATES",
        channel: "ZALO",
        action: "WITHDRAWN" as const,
        recordedAt: at(5),
      },
      {
        purpose: "ORDER_UPDATES",
        channel: "SMS",
        action: "GRANTED" as const,
        recordedAt: at(2),
      },
    ];
    expect(consentAllows(recs, "ORDER_UPDATES", "ZALO")).toBe(false);
    expect(consentAllows(recs, "ORDER_UPDATES", "SMS")).toBe(true);
    expect(consentAllows(recs, "MARKETING", "SMS")).toBe(false); // consent is per purpose
    expect(consentAllows([], "ORDER_UPDATES", "SMS")).toBe(false);
  });
});

describe("messaging: drafts, consent-checked sends, automatic sends (9.3)", () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let customerId: string;
  let orderId: string;
  let finalCod: string;
  let shopName: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, "msg");
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    shopName = (
      await admin.query<{ name: string }>(
        "SELECT name FROM tenants WHERE id = $1",
        [world.a.id],
      )
    ).rows[0]!.name;
    customerId = (
      (
        await h
          .http()
          .post("/customers")
          .set(bearer(owner))
          .send({ displayName: "Chị Hoa", phone: "0912345678" })
      ).body as { id: string }
    ).id;
    const sku = `MSG-${randomUUID().slice(0, 8)}`;
    const variantId = (
      (
        await h
          .http()
          .post("/products")
          .set(bearer(owner))
          .send({
            name: "Áo",
            variants: [{ sku, price: "150000", sellableQty: 5 }],
          })
      ).body as { variants: { id: string }[] }
    ).variants[0]!.id;
    const order = await h
      .http()
      .post("/orders")
      .set(bearer(owner))
      .set("Idempotency-Key", randomUUID())
      .send({
        customerId,
        items: [{ variantId, quantity: 2 }],
        shippingFee: "30000",
      });
    expect(order.status, JSON.stringify(order.body)).toBe(201);
    orderId = (order.body as { id: string }).id;
    finalCod = (order.body as { financial: { finalCod: string } }).financial
      .finalCod;
    const t = await h
      .http()
      .post("/message-templates")
      .set(bearer(owner))
      .send({
        key: "don_da_gui",
        purpose: "ORDER_UPDATES",
        risk: "LOW",
        body: "Chào {{ten_khach}}, {{ten_shop}} đã gửi đơn {{ma_don}}. Tiền thu khi nhận: {{tien_cod}}.",
      });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const consent = (
    action: "GRANTED" | "WITHDRAWN",
    channel = "ZALO",
    purpose = "ORDER_UPDATES",
  ) =>
    h
      .http()
      .post(`/customers/${customerId}/consents`)
      .set(bearer(owner))
      .send({ purpose, channel, action, noticeVersion: "v1" });
  const draft = (body: object) =>
    h
      .http()
      .post("/messages")
      .set(bearer(owner))
      .send({
        templateKey: "don_da_gui",
        customerId,
        orderId,
        contactChannel: "ZALO",
        ...body,
      });
  const channel = () =>
    (h.app.get(MessageChannels) as BoundMessageChannels).simulator!;

  it("FR-MSG-1 templates are versioned (the old version is archived, never changed); unknown variables and low-risk marketing are refused; only settings managers create them", async () => {
    const v2 = await h
      .http()
      .post("/message-templates")
      .set(bearer(owner))
      .send({
        key: "cam_on",
        purpose: "ORDER_UPDATES",
        risk: "NORMAL",
        body: "Cảm ơn {{ten_khach}}",
      });
    const v3 = await h
      .http()
      .post("/message-templates")
      .set(bearer(owner))
      .send({
        key: "cam_on",
        purpose: "ORDER_UPDATES",
        risk: "NORMAL",
        body: "Cảm ơn {{ten_khach}} nhiều",
      });
    expect([v2.body.version, v3.body.version]).toEqual([1, 2]);
    const all = (
      await h.http().get("/message-templates?archived=true").set(bearer(owner))
    ).body.items as { key: string; version: number; status: string }[];
    expect(
      all.filter((x) => x.key === "cam_on").map((x) => [x.version, x.status]),
    ).toEqual([
      [2, "ACTIVE"],
      [1, "ARCHIVED"],
    ]);
    await expect(
      admin.query(
        "UPDATE message_templates SET body = 'x' WHERE key = 'cam_on' AND tenant_id = $1",
        [world.a.id],
      ),
    ).rejects.toMatchObject({ code: "23000" });
    expect(
      (
        await h
          .http()
          .post("/message-templates")
          .set(bearer(owner))
          .send({
            key: "x_bad",
            purpose: "ORDER_UPDATES",
            risk: "NORMAL",
            body: "STK {{so_tai_khoan}}",
          })
      ).body.code,
    ).toBe("UNKNOWN_VARIABLE");
    expect(
      (
        await h
          .http()
          .post("/message-templates")
          .set(bearer(owner))
          .send({
            key: "km",
            purpose: "MARKETING",
            risk: "LOW",
            body: "Giảm giá!",
          })
      ).body.code,
    ).toBe("MARKETING_IS_NEVER_LOW_RISK");
    expect(
      (
        await h
          .http()
          .post("/message-templates")
          .set(bearer(staff))
          .send({
            key: "x_staff",
            purpose: "ORDER_UPDATES",
            risk: "NORMAL",
            body: "Chào",
          })
      ).status,
    ).toBe(403);
  });

  it("MSG-03 a draft is rendered from the order (COD from the calculator) and stored sealed; sending without consent is refused and recorded", async () => {
    const d = await draft({});
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect(d.body).toMatchObject({
      status: "DRAFT",
      aiDrafted: false,
      delivery: "CLIPBOARD",
    });
    expect(d.body.text).toBe(
      `Chào Chị Hoa, ${shopName} đã gửi đơn ${orderId.slice(0, 8).toUpperCase()}. Tiền thu khi nhận: ${formatVnd(finalCod)}.`,
    );
    const stored = (
      await admin.query("SELECT body_enc FROM messages WHERE id = $1", [
        d.body.id,
      ])
    ).rows[0] as { body_enc: string };
    expect(stored.body_enc).toMatch(/^v1\./);
    expect(stored.body_enc).not.toContain("Hoa");
    const s = await h
      .http()
      .post(`/messages/${d.body.id}/send`)
      .set(bearer(owner));
    expect(s.body).toMatchObject({
      status: "REFUSED",
      refusalReason: "NO_CONSENT",
      sentBy: null,
    });
    expect(
      (await h.http().post(`/messages/${d.body.id}/send`).set(bearer(owner)))
        .body.code,
    ).toBe("MESSAGE_ALREADY_DECIDED");
    expect(
      (
        await admin.query(
          "SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'message.refused' AND entity_id = $2",
          [world.a.id, d.body.id],
        )
      ).rowCount,
    ).toBe(1);
    expect(
      (
        await h
          .http()
          .post("/messages")
          .set(bearer(staff))
          .send({
            templateKey: "don_da_gui",
            customerId,
            orderId,
            contactChannel: "ZALO",
          })
      ).status,
    ).toBe(403); // order staff do not message customers
  });

  it("MSG-03 with consent a person sends (clipboard returns the text; simulated delivers it); a withdrawal stops the next send", async () => {
    expect((await consent("GRANTED")).status).toBe(201);
    const clip = await draft({});
    const sent = await h
      .http()
      .post(`/messages/${clip.body.id}/send`)
      .set(bearer(owner));
    expect(sent.body).toMatchObject({
      status: "SENT",
      sentBy: world.a.owner.id,
      sentAutomatically: false,
      isSimulated: false,
    });
    expect(sent.body.text).toContain("Chị Hoa");
    const sim = await draft({ delivery: "SIMULATED" });
    expect(
      (await h.http().post(`/messages/${sim.body.id}/send`).set(bearer(owner)))
        .body,
    ).toMatchObject({ status: "SENT", isSimulated: true });
    expect(
      channel().sent.find((x) => x.messageId === sim.body.id),
    ).toMatchObject({ contactChannel: "ZALO", tenantId: world.a.id });
    expect(
      (
        await admin.query(
          "SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND topic = 'message.sent' AND payload->>'messageId' = $2",
          [world.a.id, sim.body.id],
        )
      ).rowCount,
    ).toBe(1);
    const pending = await draft({});
    await consent("WITHDRAWN");
    expect(
      (
        await h
          .http()
          .post(`/messages/${pending.body.id}/send`)
          .set(bearer(owner))
      ).body,
    ).toMatchObject({ status: "REFUSED", refusalReason: "CONSENT_WITHDRAWN" });
    const other = await draft({ contactChannel: "SMS" }); // consent is per channel
    expect(
      (
        await h
          .http()
          .post(`/messages/${other.body.id}/send`)
          .set(bearer(owner))
      ).body.refusalReason,
    ).toBe("NO_CONSENT");
    await consent("GRANTED");
  });

  it("a draft can be cancelled; an order of another customer or a missing value is refused", async () => {
    const d = await draft({});
    expect(
      (await h.http().post(`/messages/${d.body.id}/cancel`).set(bearer(owner)))
        .body.status,
    ).toBe("CANCELLED");
    expect(
      (await h.http().post(`/messages/${d.body.id}/send`).set(bearer(owner)))
        .body.code,
    ).toBe("MESSAGE_ALREADY_DECIDED");
    const other = (
      (
        await h
          .http()
          .post("/customers")
          .set(bearer(owner))
          .send({ displayName: "Anh Nam" })
      ).body as { id: string }
    ).id;
    expect(
      (
        await h
          .http()
          .post("/messages")
          .set(bearer(owner))
          .send({
            templateKey: "don_da_gui",
            customerId: other,
            orderId,
            contactChannel: "ZALO",
          })
      ).body.code,
    ).toBe("ORDER_NOT_OF_CUSTOMER");
    expect(
      (
        await h
          .http()
          .post("/messages")
          .set(bearer(owner))
          .send({
            templateKey: "don_da_gui",
            customerId,
            contactChannel: "ZALO",
          })
      ).body.code,
    ).toBe("MISSING_VALUE");
    expect(
      (
        await h
          .http()
          .post("/messages")
          .set(bearer(owner))
          .send({ templateKey: "khong_co", customerId, contactChannel: "ZALO" })
      ).body.code,
    ).toBe("TEMPLATE_NOT_FOUND");
  });

  it("MSG-04 AI rewording: the AI sees the template only (no customer data); a draft that changes the variables falls back; an AI draft is never sent automatically", async () => {
    const ai = (h.app.get(AiProviders) as BoundAiProviders).simulator!;
    const ok = (body: string) => ({
      kind: "OK" as const,
      output: { body },
      confidence: 0.8,
      model: "sim-1",
      inputTokens: 10,
      outputTokens: 5,
    });
    ai.enqueue(
      ok(
        "Dạ {{ten_khach}} ơi, {{ten_shop}} gửi đơn {{ma_don}} rồi nha, nhận hàng thanh toán {{tien_cod}} ạ.",
      ),
    );
    const r = await draft({ reword: true });
    expect(r.body).toMatchObject({ aiDrafted: true, aiFallback: "NONE" });
    expect(r.body.text).toContain("Dạ Chị Hoa ơi");
    const prompt = ai.prompts.at(-1)!;
    expect(prompt.task).toBe("draftMessage");
    expect(prompt.prompt).toContain("{{ten_khach}}");
    expect(prompt.prompt).not.toMatch(/Hoa|0912|150\.000|300\.000/);
    ai.enqueue(
      ok(
        "Dạ {{ten_khach}} ơi, chuyển khoản trước vào STK {{so_tai_khoan}} nha",
      ),
    );
    const bad = await draft({ reword: true });
    expect(bad.body).toMatchObject({
      aiDrafted: false,
      aiFallback: "VARIABLES_CHANGED",
    });
    expect(bad.body.text).toContain("Chào Chị Hoa");
    const none = await draft({ reword: true }); // no scripted answer = no provider
    expect(none.body).toMatchObject({
      aiDrafted: false,
      aiFallback: "NO_USABLE_DRAFT",
    });
    await expect(
      admin.query(
        "UPDATE messages SET status = $2, sent_automatically = true, decided_at = now() WHERE id = $1",
        [r.body.id, "SENT"],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("FR-MSG-3 automatic sends only for an owner-allowed LOW-risk template, with consent checked at the moment of sending", async () => {
    const auto = h.app.get(AutoSendMessage);
    const run = (
      templateKey = "don_da_gui",
      channelName: "ZALO" | "SMS" = "ZALO",
    ) =>
      auto.execute(world.a.id, {
        templateKey,
        customerId,
        orderId,
        contactChannel: channelName,
      });
    expect(await run()).toEqual({
      outcome: "NOT_ALLOWED",
      reason: "TEMPLATE_NOT_ALLOWED",
    }); // default policy: nothing automatic
    const p = await h
      .http()
      .post("/policies/messaging/versions")
      .set(bearer(owner))
      .send({
        value: { autoSendTemplates: ["don_da_gui", "cam_on"] },
        reason: "báo đơn tự động",
      });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect(
      (
        await h
          .http()
          .post(`/policy-versions/${(p.body as { id: string }).id}/approve`)
          .set(bearer(owner))
      ).status,
    ).toBe(200);
    expect(await run("cam_on")).toEqual({
      outcome: "NOT_ALLOWED",
      reason: "TEMPLATE_NOT_LOW_RISK",
    }); // allowed but NORMAL risk
    const sent = await run();
    expect(sent.outcome).toBe("SENT");
    if (sent.outcome !== "SENT") return;
    const row = (
      await admin.query(
        "SELECT sent_by, sent_automatically, ai_drafted, is_simulated, drafted_by FROM messages WHERE id = $1",
        [sent.messageId],
      )
    ).rows[0];
    expect(row).toEqual({
      sent_by: null,
      sent_automatically: true,
      ai_drafted: false,
      is_simulated: true,
      drafted_by: null,
    });
    expect(channel().sent.some((x) => x.messageId === sent.messageId)).toBe(
      true,
    );
    const audit = (
      await admin.query(
        "SELECT actor_user_id, data FROM audit_logs WHERE tenant_id = $1 AND action = 'message.sent' AND entity_id = $2",
        [world.a.id, sent.messageId],
      )
    ).rows[0] as { actor_user_id: string | null; data: { actor: string } };
    expect(audit).toMatchObject({
      actor_user_id: null,
      data: { actor: "system:messaging", automatic: true },
    });
    const refused = await run("don_da_gui", "SMS"); // no SMS consent
    expect(refused.outcome).toBe("REFUSED");
  });
});
