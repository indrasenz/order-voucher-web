const { subtle } = globalThis.crypto;

function hexToBytes(hex) {
  const clean = (hex || "").trim();
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
  }
  return bytes;
}

async function verifyDiscordSignature(rawBody, signatureHex, timestamp, publicKeyHex) {
  if (!signatureHex || !timestamp || !publicKeyHex) return false;

  const key = await subtle.importKey(
    "raw",
    hexToBytes(publicKeyHex),
    { name: "Ed25519" },
    false,
    ["verify"]
  );

  const encoder = new TextEncoder();
  const message = encoder.encode(`${timestamp}${rawBody}`);
  return subtle.verify("Ed25519", key, hexToBytes(signatureHex), message);
}

async function readRawBody(req) {
  if (typeof req.body === "string") return req.body;
  if (req.body && typeof req.body === "object") return JSON.stringify(req.body);

  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

async function getSupabase() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  }
  const { createClient } = await import("@supabase/supabase-js");
  return createClient(url, key);
}

function buildUpdatedComponents(statusText) {
  return [
    {
      type: 1,
      components: [
        {
          type: 2,
          style: 2,
          label: statusText,
          custom_id: "status_done",
          disabled: true
        }
      ]
    }
  ];
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const publicKey = process.env.DISCORD_PUBLIC_KEY;
  const signature = req.headers["x-signature-ed25519"];
  const timestamp = req.headers["x-signature-timestamp"];
  const rawBody = await readRawBody(req);

  const isValid = await verifyDiscordSignature(rawBody, signature, timestamp, publicKey);
  if (!isValid) {
    return res.status(401).json({ error: "Invalid request signature" });
  }

  const interaction = JSON.parse(rawBody);

  // 1. PING dari Discord
  if (interaction.type === 1) {
    return res.status(200).json({ type: 1 });
  }

  // 2. Klik Tombol (Message Component)
  if (interaction.type === 3) {
    const customId = interaction.data?.custom_id || "";

    if (customId.startsWith("acc_")) {
      const orderCode = customId.slice(4);
      return res.status(200).json({
        type: 9,
        data: {
          custom_id: `modal_acc_${orderCode}`,
          title: `ACC Order ${orderCode}`.slice(0, 45),
          components: [
            {
              type: 1,
              components: [
                {
                  type: 4,
                  custom_id: "voucher_code",
                  label: "Kode Voucher",
                  style: 1,
                  placeholder: "Masukkan kode voucher",
                  required: true
                }
              ]
            }
          ]
        }
      });
    }

    if (customId.startsWith("reject_")) {
      const orderCode = customId.slice(7);
      const supabase = await getSupabase();

      const { error } = await supabase
        .from("orders")
        .update({ status: "REJECTED" })
        .eq("order_code", orderCode);

      if (error) {
        console.error("Supabase reject error:", error.message);
        return res.status(200).json({
          type: 4,
          data: { content: `Gagal menolak order ${orderCode}: ${error.message}`, flags: 64 }
        });
      }

      return res.status(200).json({
        type: 7,
        data: {
          content: `Order **${orderCode}** ditolak (REJECTED).`,
          components: buildUpdatedComponents("DITOLAK")
        }
      });
    }
  }

  // 3. Submit Modal
  if (interaction.type === 5) {
    const modalCustomId = interaction.data?.custom_id || "";
    if (modalCustomId.startsWith("modal_acc_")) {
      const orderCode = modalCustomId.slice(10);
      const voucherCode =
        interaction.data?.components?.[0]?.components?.[0]?.value?.trim() || "";

      if (!voucherCode) {
        return res.status(200).json({
          type: 4,
          data: { content: "Kode voucher tidak boleh kosong.", flags: 64 }
        });
      }

      const supabase = await getSupabase();
      const { error } = await supabase
        .from("orders")
        .update({ status: "PAID", voucher_code: voucherCode })
        .eq("order_code", orderCode);

      if (error) {
        console.error("Supabase paid error:", error.message);
        return res.status(200).json({
          type: 4,
          data: { content: `Gagal update Supabase untuk ${orderCode}: ${error.message}`, flags: 64 }
        });
      }

      return res.status(200).json({
        type: 7,
        data: {
          content: `Order **${orderCode}** di-ACC (PAID) dengan voucher: \`${voucherCode}\``,
          components: buildUpdatedComponents("SUDAH PAID")
        }
      });
    }
  }

  console.error("Unhandled interaction:", {
    type: interaction.type,
    customId: interaction.data?.custom_id
  });
  return res.status(400).json({ error: "Unhandled interaction" });
}
