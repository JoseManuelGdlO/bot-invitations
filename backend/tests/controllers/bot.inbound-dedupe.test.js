import { jest } from "@jest/globals";
import { loadWithMocks } from "../helpers/loadWithMocks.js";
import { createInstance } from "../helpers/models.js";

describe("handleInboundWhatsapp dedupe", () => {
  let handleInboundWhatsapp;
  let processGuestMessage;
  let resolveGuestForInbound;
  let rememberWhatsappChatId;
  let claimInboundEvent;
  let enqueueJob;
  let models;

  const guest = createInstance({ id: "gst_1", eventId: "evt_1", phone: "6181556489" });
  const event = createInstance({ id: "evt_1", ownerId: "usr_1" });
  const integration = { id: "int_1", ownerUserId: "usr_1" };
  const payload = {
    deviceId: "dev_1",
    type: "message.inbound",
    normalized: {
      from: "5216181556489@s.whatsapp.net",
      fromPhone: "6181556489",
      content: { type: "text", text: "hola" },
    },
  };
  const rawBody = JSON.stringify(payload);

  beforeEach(async () => {
    processGuestMessage = jest.fn(async () => ({ skipped: false, reply: "ok", conversationId: "c1" }));
    resolveGuestForInbound = jest.fn(async () => ({ guest, event }));
    rememberWhatsappChatId = jest.fn(async () => guest);
    claimInboundEvent = jest.fn(async () => ({ duplicate: false }));
    enqueueJob = jest.fn(async () => undefined);

    const loaded = await loadWithMocks("src/controllers/bot.controller.js", {
      extraMocks: {
        "src/services/outbound.worker.js": () => ({ enqueueJob }),
        "src/services/bot/bot.service.js": () => ({
          processGuestMessage,
          rememberWhatsappChatId,
          resolveGuestForInbound,
        }),
        "src/services/inbound-dedupe.service.js": () => ({
          claimInboundEvent,
          inboundDedupeKey: () => "body:test-key",
        }),
      },
    });
    handleInboundWhatsapp = loaded.mod.handleInboundWhatsapp;
    models = loaded.models;
  });

  function reactionPayload() {
    return {
      deviceId: "dev_1",
      type: "message.inbound",
      normalized: {
        from: "5216181556489@s.whatsapp.net",
        fromPhone: "6181556489",
        messageId: "wamid.reaction",
        content: { type: "reaction", text: "" },
      },
    };
  }

  test("primer inbound llama al bot", async () => {
    const result = await handleInboundWhatsapp({ payload, integration, rawBody });
    expect(result.reason).toBe("ai_reply");
    expect(processGuestMessage).toHaveBeenCalledTimes(1);
    expect(processGuestMessage).toHaveBeenCalledWith(expect.objectContaining({ awaitTurn: false }));
    expect(claimInboundEvent).toHaveBeenCalled();
  });

  test("sin integración WC busca invitado y llama al bot", async () => {
    const result = await handleInboundWhatsapp({ payload, rawBody });
    expect(resolveGuestForInbound).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerUserId: null,
        displayPhone: "6181556489",
      }),
    );
    expect(result.reason).toBe("ai_reply");
    expect(processGuestMessage).toHaveBeenCalledTimes(1);
  });

  test("replay del mismo evento no llama al bot", async () => {
    claimInboundEvent.mockResolvedValueOnce({ duplicate: true });
    const result = await handleInboundWhatsapp({ payload, integration, rawBody });
    expect(result).toEqual({
      processed: true,
      reason: "duplicate_event",
      eventId: "evt_1",
      guestId: "gst_1",
    });
    expect(processGuestMessage).not.toHaveBeenCalled();
    expect(enqueueJob).not.toHaveBeenCalled();
  });

  test("reacción con el bot apagado no envía el aviso de solo texto", async () => {
    models.AiConfig.findOne.mockResolvedValue({ botEnabled: false });
    const result = await handleInboundWhatsapp({
      payload: reactionPayload(),
      integration,
      rawBody: JSON.stringify(reactionPayload()),
    });
    expect(result).toEqual({
      processed: true,
      reason: "bot_disabled",
      eventId: "evt_1",
      guestId: "gst_1",
    });
    expect(enqueueJob).not.toHaveBeenCalled();
    expect(processGuestMessage).not.toHaveBeenCalled();
    expect(claimInboundEvent).toHaveBeenCalled();
  });

  test("reacción con el bot encendido sigue enviando el aviso de solo texto", async () => {
    models.AiConfig.findOne.mockResolvedValue({ botEnabled: true });
    const result = await handleInboundWhatsapp({
      payload: reactionPayload(),
      integration,
      rawBody: JSON.stringify(reactionPayload()),
    });
    expect(result.reason).toBe("not_text_message");
    expect(enqueueJob).toHaveBeenCalledWith(
      "whatsapp.send",
      expect.objectContaining({
        text: "Por ahora solo puedo responder a mensajes de texto. Escribe tu consulta.",
        guestId: "gst_1",
        eventId: "evt_1",
      }),
    );
    expect(processGuestMessage).not.toHaveBeenCalled();
  });
});
