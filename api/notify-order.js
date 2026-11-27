export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const botToken = process.env.DISCORD_BOT_TOKEN;
  const channelId = process.env.DISCORD_CHANNEL_ID;

  if (!botToken || !channelId) {
    return res.status(500).json({ error: "Missing Discord env vars" });
  }

  const { orderCode, itemName, amount, proofUrl } = req.body || {};
  if (!orderCode) {
    return res.status(400).json({ error: "orderCode is required" });
  }

  const cleanOrderCode = String(orderCode).trim();

  const embed = {
    title: `Order Baru: ${cleanOrderCode}`,
    color: 0xf59e0b,
    fields: [
      { name: "Kode Order", value: cleanOrderCode, inline: true },
      { name: "Item", value: String(itemName || "-"), inline: true },
      { name: "Nominal", value: String(amount || "-"), inline: true }
    ],
    timestamp: new Date().toISOString()
  };

  if (proofUrl) {
    embed.image = { url: String(proofUrl) };
  }

  const components = [
    {
      type: 1,
      components: [
        {
          type: 2,
          style: 3,
          label: "ACC & Isi Voucher",
          custom_id: `acc_${cleanOrderCode}`
        },
        {
          type: 2,
          style: 4,
          label: "Tolak",
          custom_id: `reject_${cleanOrderCode}`
        },
        {
          type: 2,
          style: 2,
          label: "Pembayaran Tidak Valid",
          custom_id: `invalid_payment:${cleanOrderCode}`
        }
      ]
    }
  ];

  const discordRes = await fetch(
    `https://discord.com/api/v10/channels/${channelId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bot ${botToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ embeds: [embed], components })
    }
  );

  const data = await discordRes.json();
  if (!discordRes.ok) {
    return res.status(discordRes.status).json({ error: data });
  }

  return res.status(200).json({ ok: true, messageId: data.id });
}
