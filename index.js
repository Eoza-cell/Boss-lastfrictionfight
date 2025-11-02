const express = require('express');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const axios = require('axios');

const app = express();
const port = 3000;

let sock;
let pairingCode = null;
let phoneNumber = null;
let isPairing = false;

const combatState = {};

app.use(express.urlencoded({ extended: true }));

app.get('/', (req, res) => {
    if (pairingCode) {
        res.send(`<h1>Votre code de pairage WhatsApp</h1><p>Copiez ce code : <strong>${pairingCode}</strong></p>`);
    } else if (isPairing) {
        res.send(`<h1>Génération de votre code en cours...</h1><p>Veuillez patienter. La page s'actualisera automatiquement.</p><script>setTimeout(() => { window.location.reload(); }, 2000);</script>`);
    } else {
        res.send(`<h1>Entrez votre numéro de téléphone</h1><form action="/pair" method="post"><input type="text" name="phoneNumber" placeholder="Ex: 33xxxxxxxxx" required><button type="submit">Générer le code</button></form>`);
    }
});

app.post('/pair', async (req, res) => {
    phoneNumber = req.body.phoneNumber.replace(/[^0-9]/g, '');
    if (!phoneNumber) { return res.status(400).send('Numéro de téléphone invalide.'); }
    isPairing = true;
    pairingCode = null;
    await connectToWhatsApp();
    res.redirect('/');
});

function analyzePlayerResponse(responseText) {
    const text = responseText.toLowerCase();
    const actions = ['esquive', 'recule', 'décale', 'saute', 'baisse', 'bloque'];
    const precision = ['gauche', 'droite', 'pivotant', 'mètre', 'bond', 'torse', 'bras'];
    const actionFound = actions.some(verb => text.includes(verb));
    const precisionScore = precision.filter(word => text.includes(word)).length;

    if (!actionFound) {
        return { success: false, message: "❌ Votre réponse est trop vague. L'attaque vous touche !", damageMultiplier: 1, action: "a échoué sa défense" };
    }
    if (precisionScore >= 2) {
        return { success: true, message: `⚡ Tu te décales de 1 mètre à gauche en pivotant le torse. Esquive parfaite !`, damageMultiplier: 0, action: "a fait une esquive précise" };
    } else {
        return { success: true, message: `💬 Tu esquives, mais sans grande précision. Le coup te frôle et te déséquilibre.`, damageMultiplier: 0.5, action: "a esquivé de justesse" };
    }
}

async function getBossAttackFromAI(playerState) {
    let prompt;
    if (playerState.lastPlayerAction) {
        prompt = `En tant que Lord Asterion, un boss de combat steampunk, décris ta prochaine attaque cinématique. Ta dernière attaque a été contrée car le joueur ${playerState.lastPlayerAction}. Adapte-toi et surprends-le. L'attaque doit être une phrase unique et percutante.`;
    } else {
        prompt = "En tant que Lord Asterion, un boss de combat steampunk, décris ta première attaque du combat. Elle doit être une phrase unique, impressionnante et précise.";
    }

    try {
        const response = await axios.get(`https://text.pollinations.ai/${encodeURIComponent(prompt)}?model=mistral&temperature=1.3`);
        // Nettoyage amélioré : supprime les guillemets et les caractères non standards
        let attackText = response.data.trim().replace(/"/g, '');
        attackText = attackText.replace(/(\r\n|\n|\r)/gm," "); // Remplace les sauts de ligne par des espaces
        attackText = attackText.replace(/[^a-zA-Z0-9.,éàèçùâêîôûëïü!? ]/g, '');


        // Dégâts variables basés sur la longueur de la réponse (logique simple pour varier)
        const damage = 10 + Math.floor(attackText.length / 15);

        return { name: "Attaque IA", damage: Math.min(30, damage), warning: attackText, target: "Dynamique" }; // Plafond à 30
    } catch (error) {
        console.error("Erreur lors de la récupération de l'attaque de l'IA:", error);
        return { name: "Poing mécanique", damage: 15, warning: "Lord Asterion, confronté à une erreur système, lance une attaque mécanique prévisible mais puissante.", target: "Torse" };
    }
}


async function bossAttack(playerId) {
    const playerState = combatState[playerId];
    if (!playerState || !playerState.inCombat) return;

    const attack = await getBossAttackFromAI(playerState);
    playerState.currentAttack = attack;

    await sock.sendMessage(playerId, { text: `💨 ${attack.warning}` });
    playerState.lastActionTime = Date.now();

    playerState.attackTimer = setTimeout(async () => {
        const timeSinceWarning = Date.now() - playerState.lastActionTime;
        if (timeSinceWarning >= 3000) {
            playerState.playerHealth -= attack.damage;
            playerState.lastPlayerAction = "a été trop lent pour réagir";

            if (playerState.playerHealth <= 0) {
                await sock.sendMessage(playerId, { text: `💥 Le coup t'atteint de plein fouet. Tu t'effondres, vaincu.\n\nGAME OVER` });
                delete combatState[playerId];
            } else {
                await sock.sendMessage(playerId, { text: `💥 Trop lent ! L'impact te plie en deux ! Tu perds ${attack.damage} PV.\nIl te reste ${playerState.playerHealth} PV.` });
                setTimeout(() => bossAttack(playerId), 2000);
            }
        }
    }, 3000);
}

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    sock = makeWASocket({ auth: state, printQRInTerminal: false, browser: ['Ubuntu', 'Chrome', '128.0.6613.86'], version: [2, 3000, 1025190524], getMessage: async key => ({ conversation: '🔄 Réessaye d\'envoyer ton message' }) });

    if (!sock.authState.creds.registered && phoneNumber) {
        setTimeout(async () => {
            try {
                const code = await sock.requestPairingCode(phoneNumber);
                pairingCode = code; isPairing = false; console.log(`Your pairing code: ${code}`);
            } catch (error) { console.error('Failed to request pairing code:', error); isPairing = false; }
        }, 3000);
    }

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            isPairing = false;
            const shouldReconnect = (lastDisconnect.error instanceof Boom)?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) { connectToWhatsApp(); }
        } else if (connection === 'open') { console.log('Connection opened!'); }
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const msg = messages[0];
        if (!msg.message) return;
        const playerId = msg.key.remoteJid;
        const messageText = msg.message.conversation || msg.message.extendedTextMessage?.text;
        if (!messageText) return;
        const playerState = combatState[playerId];
        if (playerState && playerState.inCombat) {
            const timeSinceWarning = Date.now() - playerState.lastActionTime;
            if (timeSinceWarning < 3000) {
                clearTimeout(playerState.attackTimer);
                playerState.lastActionTime = Date.now();
                const analysis = analyzePlayerResponse(messageText);
                playerState.lastPlayerAction = analysis.action;
                const damageTaken = Math.floor(playerState.currentAttack.damage * analysis.damageMultiplier);
                playerState.playerHealth -= damageTaken;
                let responseMessage = analysis.message;
                if (damageTaken > 0) {
                    responseMessage += `\nTu perds ${damageTaken} PV. Il te reste ${playerState.playerHealth} PV.`;
                }
                await sock.sendMessage(playerId, { text: responseMessage });
                if (playerState.playerHealth <= 0) {
                     await sock.sendMessage(playerId, { text: `Même ton esquive partielle n'a pas suffi. Tu succombes à tes blessures.\n\nGAME OVER` });
                     delete combatState[playerId];
                } else {
                    await sock.sendMessage(playerId, { text: `Asterion se réajuste, analysant ton mouvement...` });
                    setTimeout(() => bossAttack(playerId), 3000);
                }
            }
        } else if (messageText.toLowerCase() === '!combat') {
            combatState[playerId] = { inCombat: true, playerHealth: 100, bossHealth: 100, lastActionTime: Date.now(), attackTimer: null, currentAttack: null, lastPlayerAction: null };
            await sock.sendMessage(playerId, { text: '⚔️ Le combat contre Lord Asterion commence ! ⚔️\n\nVous avez 100 PV.\nLord Asterion a 100 PV.\n\nPréparez-vous !' });
            setTimeout(() => bossAttack(playerId), 2000);
        }
    });
}

app.listen(port, () => {
    console.log(`Server listening on http://localhost:${port}`);
});
