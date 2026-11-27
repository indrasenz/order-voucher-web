const DISCORD_PUBLIC_KEY = process.env.DISCORD_PUBLIC_KEY || "";
const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

function hexToUint8Array(hex) {
  const clean = hex.trim();
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
  }
  return bytes;
}

async function verifyDiscordSignature(rawBody, signatureHex, timestamp) {
  if (!DISCORD_PUBLIC_KEY || !signatureHex || !timestamp) return false;

  try {
    const publicKeyBytes = hexToUint8Array(DISCORD_PUBLIC_KEY);
    const sigBytes = hexToUint8Array(signatureHex);
    const encoder = new TextEncoder();
    const message = encoder.encode(timestamp + rawBody);

    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      publicKeyBytes,
      { name: "Ed25519" },
      false,
      ["verify"]
    );

    return await crypto.subtle.verify("Ed25519", cryptoKey, sigBytes, message);
  } catch (err) {
    console.error("Signature verify error:", err);
    return false;
  }
}

async function readRawBody(req) {
  if (typeof req.body === "string") return req.body;
  if (req.body && Buffer.isBuffer(req.body)) return req.body.toString("utf8");

  return await new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

async function sbFetch(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1${path}`, {
    ...options,
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }

  if (!res.ok) {
    throw new Error(`Supabase error (${res.status}): ${typeof json === "string" ? json : JSON.stringify(json)}`);
  }
  return json;
}

function getModalVoucherValue(interaction) {
  const rows = interaction.data?.components || [];
  for (const row of rows) {
    for (const comp of row.components || []) {
      if (comp.custom_id === "voucher_input") {
        return String(comp.value || "").trim();
      }
    }
  }
  return "";
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const rawBody = await readRawBody(req);
  const signature = req.headers["x-signature-ed25519"];
  const timestamp = req.headers["x-signature-timestamp"];

  const isValid = await verifyDiscordSignature(rawBody, signature, timestamp);
  if (!isValid) {
    return res.status(401).json({ error: "Invalid request signature" });
  }

  let interaction;
  try {
    interaction = JSON.parse(rawBody);
  } catch {
    return res.status(400).json({ error: "Invalid JSON" });
  }

  // Type 1: PING verifikasi endpoint Discord
  if (interaction.type === 1) {
    return res.status(200).json({ type: 1 });
  }

  const clickerName =
    interaction.member?.user?.username ||
    interaction.user?.username ||
    "Admin";

  // Type 3: MESSAGE_COMPONENT (Klik tombol ACC atau Tolak)
  if (interaction.type === 3) {
    const customId = String(interaction.data?.custom_id || "");
    const [action, orderCode] = customId.split(":");

    if (!orderCode) {
      return res.status(200).json({
        type: 4,
        data: { content: "Order Code tidak ditemukan pada tombol.", flags: 64 }
      });
    }

    // Klik ACC -> buka pop-up Modal untuk input kode voucher manual
    if (action === "acc") {
      return res.status(200).json({
        type: 9, // MODAL
        data: {
          custom_id: `modal_acc:${orderCode}`,
          title: `ACC Order ${orderCode.slice(-10)}`,
          components: [
            {
              type: 1, // Action Row
              components: [
                {
                  type: 4, // Text Input
                  custom_id: "voucher_input",
                  label: "Kode Voucher",
                  style: 1, // Short
                  placeholder: "Ketik kode voucher di sini...",
                  required: true,
                  min_length: 1,
                  max_length: 120
                }
              ]
            }
          ]
        }
      });
    }

    // Klik Tolak -> ubah status order jadi REJECTED
    if (action === "tolak") {
      try {
        await sbFetch(`/orders?order_code=eq.${encodeURIComponent(orderCode)}`, {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ status: "REJECTED" })
        });

        const existingEmbed = interaction.message?.embeds?.[0] || {};
        const updatedEmbed = {
          ...existingEmbed,
          title: `❌ ORDER DITOLAK — ${orderCode}`,
          color: 0xef4444,
          fields: [
            ...(existingEmbed.fields || []),
            { name: "Status", value: "`REJECTED`", inline: true },
            { name: "Diproses Oleh", value: clickerName, inline: true }
          ]
        };

        return res.status(200).json({
          type: 7, // UPDATE_MESSAGE
          data: {
            embeds: [updatedEmbed],
            components: []
          }
        });
      } catch (err) {
        console.error("Reject error:", err);
        return res.status(200).json({
          type: 4,
          data: { content: `Gagal menolak order \`${orderCode}\`: ${err.message}`, flags: 64 }
        });
      }
    }
  }

  // Type 5: MODAL_SUBMIT (Admin submit kode voucher manual)
  if (interaction.type === 5) {
    const customId = String(interaction.data?.custom_id || "");
    const [prefix, orderCode] = customId.split(":");
    const voucherCode = getModalVoucherValue(interaction);

    if (prefix !== "modal_acc" || !orderCode || !voucherCode) {
      return res.status(200).json({
        type: 4,
        data: { content: "Kode voucher tidak boleh kosong.", flags: 64 }
      });
    }

    try {
      await sbFetch(`/orders?order_code=eq.${encodeURIComponent(orderCode)}`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          status: "PAID",
          voucher_code: voucherCode
        })
      });

      const existingEmbed = interaction.message?.embeds?.[0] || {};
      const updatedEmbed = {
        ...existingEmbed,
        title: `✅ ORDER DI-ACC — ${orderCode}`,
        color: 0x10b981,
        fields: [
          ...(existingEmbed.fields || []),
          { name: "Status", value: "`PAID`", inline: true },
          { name: "Kode Voucher", value: `\`${voucherCode}\``, inline: true },
          { name: "Diproses Oleh", value: clickerName, inline: true }
        ]
      };

      // Update pesan asli di channel & hilangkan tombol
      if (interaction.message) {
        return res.status(200).json({
          type: 7,
          data: {
            embeds: [updatedEmbed],
            components: []
          }
        });
      }

      // Fallback balasan ephemeral jika message tidak terlampir pada payload modal
      return res.status(200).json({
        type: 4,
        data: {
          content: `Order \`${orderCode}\` di-ACC dengan voucher \`${voucherCode}\`.`,
          flags: 64
        }
      });
    } catch (err) {
      console.error("Modal submit error:", err);
      return res.status(200).json({
        type: 4,
        data: {
          content: `Gagal menyimpan voucher untuk \`${orderCode}\`: ${err.message}`,
          flags: 64
        }
      });
    }
  }

  return res.status(200).json({
    type: 4,
    data: { content: "Interaksi diterima.", flags: 64 }
  });
}
