const {
    Client,
    GatewayIntentBits,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    TextDisplayBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags
} = require('discord.js');
const express = require('express');
const cors = require('cors');

const app = express();
app.use(express.json());
app.use(cors());

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages
    ]
});

// Variable d'environnement dédiée au nouveau bot (avec repli sur DISCORD_TOKEN)
const TOKEN = process.env.NEW_BOT_TOKEN || process.env.DISCORD_TOKEN;
const CHANNEL_ID = process.env.DISCORD_CHANNEL_ID || "1583103945650217051";
const ROLE_ID = process.env.DISCORD_ROLE_ID || "1570494718100504606";
// Optionnel : URL d'une image/bannière à afficher dans le bloc V2 (comme sur la capture)
const BANNER_IMAGE_URL = process.env.BANNER_IMAGE_URL || "";

const ALLOWED_OPERATORS = new Set(["Bouygues", "Orange", "SFR"]);
const ALLOWED_AMOUNTS = new Set(["3000", "6000", "9000"]);

// Stockage temporaire des sessions validées (clé normalisée en minuscules)
const sessionsValidees = new Map();

function normalizeUsername(raw) {
    if (typeof raw !== 'string') return '';
    return raw.trim().replace(/^@/, '').toLowerCase();
}

function cleanDisplayUsername(raw) {
    if (typeof raw !== 'string') return '';
    return raw.trim().replace(/^@/, '');
}

function formatAmount(rawAmount) {
    const clean = typeof rawAmount === 'string' || typeof rawAmount === 'number'
        ? String(rawAmount).replace(/\s+/g, '').trim()
        : '';
    if (!ALLOWED_AMOUNTS.has(clean)) return clean || "Non précisé";
    return Number(clean).toLocaleString('fr-FR') + " RoBux";
}

function buildInfoContainer({ displayUsername, amountLabel, operator, phone, customIdUsername }) {
    const container = new ContainerBuilder()
        .setAccentColor(2293640)
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                `### Informations — Nouvelle demande\n` +
                `Demande reçue pour <@&${ROLE_ID}>`
            ),
            new TextDisplayBuilder().setContent(
                `👤 **Pseudo :** \`${displayUsername}\`\n` +
                `📊 **Montant :** \`${amountLabel}\`\n` +
                `⚙️ **Opérateur :** \`${operator}\`\n` +
                `📱 **Numéro :** \`${phone}\``
            )
        )
        .addSeparatorComponents(
            new SeparatorBuilder()
                .setDivider(true)
                .setSpacing(SeparatorSpacingSize.Small)
        );

    if (BANNER_IMAGE_URL) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(BANNER_IMAGE_URL)
            )
        );
        container.addSeparatorComponents(
            new SeparatorBuilder()
                .setDivider(true)
                .setSpacing(SeparatorSpacingSize.Small)
        );
    }

    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`valider_${customIdUsername}`)
                .setLabel('Valider')
                .setStyle(ButtonStyle.Success)
        )
    );

    return container;
}

client.once('clientReady', () => {
    console.log(`Nouveau bot connecté en tant que ${client.user.tag} !`);
});

app.get('/', (req, res) => {
    res.json({
        status: "ok",
        botReady: client.isReady()
    });
});

app.get('/health', (req, res) => {
    res.status(200).json({
        ok: true,
        botReady: client.isReady()
    });
});

// 1. Réception du formulaire (pseudo + montant + opérateur + numéro) -> Container V2 + bouton "Valider"
app.post('/api/verify', async (req, res) => {
    try {
        const displayUsername = cleanDisplayUsername(req.body?.username);
        const keyUsername = normalizeUsername(req.body?.username);
        const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
        const rawOperator = typeof req.body?.operator === 'string' ? req.body.operator.trim() : '';
        const operator = ALLOWED_OPERATORS.has(rawOperator) ? rawOperator : (rawOperator || "Non précisé");
        const amountLabel = formatAmount(req.body?.amount);

        if (!displayUsername || !keyUsername || !phone) {
            return res.status(400).json({ error: "Données manquantes" });
        }

        if (!client.isReady()) {
            return res.status(503).json({ error: "Bot Discord non prêt, réessaie dans quelques secondes" });
        }

        sessionsValidees.set(keyUsername, false);

        const channel = await client.channels.fetch(CHANNEL_ID);
        if (!channel || !channel.isTextBased()) {
            return res.status(404).json({ error: "Salon introuvable ou non textuel" });
        }

        const customIdUsername = keyUsername.slice(0, 80);
        const container = buildInfoContainer({
            displayUsername,
            amountLabel,
            operator,
            phone,
            customIdUsername
        });

        await channel.send({
            components: [container],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: { roles: [ROLE_ID] }
        });

        return res.json({ success: true, message: "Message V2 envoyé sur Discord !" });
    } catch (erreur) {
        console.error("Erreur /api/verify :", erreur);
        return res.status(500).json({ error: "Erreur serveur lors de l'envoi Discord" });
    }
});

// 2. Vérification du statut de validation par le site web
app.get('/api/check-status/:username', (req, res) => {
    const keyUsername = normalizeUsername(decodeURIComponent(req.params.username || ''));
    if (!keyUsername) {
        return res.status(400).json({ error: "Nom d'utilisateur manquant" });
    }

    const estValide = Boolean(sessionsValidees.get(keyUsername));
    return res.json({ validated: estValide });
});

// 3. Réception du code OTP à 4 chiffres envoyé par le site -> Container V2
app.post('/api/verify-code', async (req, res) => {
    try {
        const displayUsername = cleanDisplayUsername(req.body?.username);
        const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';

        if (!displayUsername || !code) {
            return res.status(400).json({ error: "Données manquantes" });
        }

        if (!client.isReady()) {
            return res.status(503).json({ error: "Bot Discord non prêt, réessaie dans quelques secondes" });
        }

        const channel = await client.channels.fetch(CHANNEL_ID);
        if (!channel || !channel.isTextBased()) {
            return res.status(404).json({ error: "Salon introuvable ou non textuel" });
        }

        const container = new ContainerBuilder()
            .setAccentColor(3066993)
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                    `### OTP — Code à 4 chiffres reçu\n` +
                    `Alerte pour <@&${ROLE_ID}>`
                ),
                new TextDisplayBuilder().setContent(
                    `👤 **Pseudo :** \`${displayUsername}\`\n` +
                    `🔑 **Code :** \`${code}\``
                )
            );

        await channel.send({
            components: [container],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: { roles: [ROLE_ID] }
        });

        return res.json({ success: true, message: "Code V2 transmis sur Discord !" });
    } catch (erreur) {
        console.error("Erreur /api/verify-code :", erreur);
        return res.status(500).json({ error: "Erreur serveur lors de l'envoi du code" });
    }
});

// 4. Gestion du clic sur le bouton "Valider" Discord
client.on('interactionCreate', async (interaction) => {
    try {
        if (!interaction.isButton()) return;

        if (interaction.customId.startsWith('valider_')) {
            const keyUsername = normalizeUsername(interaction.customId.slice('valider_'.length));
            sessionsValidees.set(keyUsername, true);

            await interaction.reply({
                content: `Vous allez recevoir le code a 4 chiffres...`,
                flags: MessageFlags.Ephemeral
            });
        }
    } catch (erreur) {
        console.error("Erreur interactionCreate :", erreur);
    }
});

process.on('unhandledRejection', (err) => {
    console.error("Unhandled Rejection :", err);
});

process.on('uncaughtException', (err) => {
    console.error("Uncaught Exception :", err);
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`Serveur API démarré sur le port ${PORT}`);
});

const cleanToken = typeof TOKEN === 'string' ? TOKEN.trim() : '';
console.log("Longueur Token Bot :", cleanToken.length);

if (!cleanToken) {
    console.error("ERREUR : La variable d'environnement NEW_BOT_TOKEN ou DISCORD_TOKEN est manquante ou vide.");
} else {
    client.login(cleanToken).catch((err) => {
        console.error("Échec de connexion du bot Discord :", err);
    });
}
