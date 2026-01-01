const socket = io();

// State
let myUsername = localStorage.getItem('anon_username');
let myDisplay = localStorage.getItem('anon_display');
let currentRoomId = null;
let roomKey = null; 
let timerInterval = null;
let typingTimeout = null; 

// --- AUDIO SYSTEM (Web Audio API) ---
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

function playTone(freq, type, duration) {
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    
    osc.type = type; 
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    
    gain.gain.setValueAtTime(0.1, audioCtx.currentTime); 
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);

    osc.connect(gain);
    gain.connect(audioCtx.destination);
    
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
}

const sfx = {
    message: () => playTone(1200, 'square', 0.1), 
    join: () => playTone(600, 'sine', 0.3),       
    leave: () => playTone(300, 'sawtooth', 0.3),  
    error: () => playTone(150, 'sawtooth', 0.5),  
    type: () => playTone(2000, 'sine', 0.05)      
};

// --- DOM ELEMENTS ---
const screens = {
    identity: document.getElementById('screen-identity'),
    lobby: document.getElementById('screen-lobby'),
    chat: document.getElementById('screen-chat')
};

// --- INITIALIZATION ---
if (myUsername) {
    showScreen('lobby');
    document.getElementById('display-user').innerText = `${myDisplay} (${myUsername})`;
} else {
    showScreen('identity');
}

// --- LOGOUT ---
function logout() {
    localStorage.removeItem('anon_username');
    localStorage.removeItem('anon_display');
    myUsername = null;
    myDisplay = null;
    document.getElementById('inp-display-name').value = '';
    document.getElementById('inp-username').value = '';
    showScreen('identity');
}

function showScreen(name) {
    Object.values(screens).forEach(s => s.classList.add('hidden'));
    screens[name].classList.remove('hidden');
}

// --- POPUP SYSTEM (FIXED) ---
const modal = document.getElementById('custom-modal');
const modalText = document.getElementById('modal-text');
const btnOk = document.getElementById('btn-modal-ok');
const btnCancel = document.getElementById('btn-modal-cancel');

function showPopup(msg, onConnect = null) {
    sfx.error(); 
    modalText.innerText = msg;
    btnCancel.classList.add('hidden'); 
    btnOk.innerText = "ACKNOWLEDGE";
    
    btnOk.onclick = () => {
        closeModal();
        if (onConnect) onConnect(); 
    };
    
    modal.classList.remove('hidden');
}

function askConfirm(msg, onYes) {
    sfx.error(); 
    modalText.innerText = msg;
    btnCancel.classList.remove('hidden'); 
    btnOk.innerText = "CONFIRM";
    
    // 1. Handle OK Click
    btnOk.onclick = () => {
        closeModal();
        onYes();
    };

    // 2. FIXED: Handle CANCEL Click
    btnCancel.onclick = () => {
        closeModal();
    };
    
    modal.classList.remove('hidden');
}

function closeModal() {
    modal.classList.add('hidden');
}

// --- IDENTITY ---
function saveIdentity() {
    const disp = document.getElementById('inp-display-name').value;
    const user = document.getElementById('inp-username').value;
    
    if (!disp || !user) return showPopup('ERROR: Display Name and Username are required.');

    localStorage.setItem('anon_display', disp);
    localStorage.setItem('anon_username', user);
    myDisplay = disp;
    myUsername = user;
    
    document.getElementById('display-user').innerText = `${disp} (${user})`;
    showScreen('lobby');
}

// --- KEYPRESS LISTENER ---
const msgInput = document.getElementById('msg-input');

msgInput.addEventListener("keypress", function(event) {
    if (event.key === "Enter") {
        event.preventDefault();
        sendMessage();
    }
});

msgInput.addEventListener("input", () => {
    socket.emit('typing', { roomId: currentRoomId, username: myUsername });
    if (typingTimeout) clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
        socket.emit('stopTyping', { roomId: currentRoomId, username: myUsername });
    }, 1000); 
});

// --- CRYPTO FUNCTIONS ---
async function deriveKey(password) {
    const enc = new TextEncoder();
    const keyMaterial = await window.crypto.subtle.importKey(
        "raw", enc.encode(password), { name: "PBKDF2" }, false, ["deriveKey"]
    );
    return window.crypto.subtle.deriveKey(
        {
            name: "PBKDF2", salt: enc.encode("somesalt"), 
            iterations: 100000, hash: "SHA-256"
        },
        keyMaterial,
        { name: "AES-GCM", length: 256 },
        true, ["encrypt", "decrypt"]
    );
}

async function hashPassword(password) {
    const enc = new TextEncoder();
    const hash = await window.crypto.subtle.digest('SHA-256', enc.encode(password));
    return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function encryptMessage(text) {
    const enc = new TextEncoder();
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await window.crypto.subtle.encrypt(
        { name: "AES-GCM", iv: iv }, roomKey, enc.encode(text)
    );
    return {
        data: Array.from(new Uint8Array(encrypted)),
        iv: Array.from(iv)
    };
}

async function decryptMessage(encryptedData, ivArr) {
    try {
        const decrypted = await window.crypto.subtle.decrypt(
            { name: "AES-GCM", iv: new Uint8Array(ivArr) },
            roomKey,
            new Uint8Array(encryptedData)
        );
        return new TextDecoder().decode(decrypted);
    } catch (e) {
        return "[Decryption Failed]";
    }
}

// --- ROOM ACTIONS ---
async function createRoom() {
    const name = document.getElementById('create-room-name').value;
    const pass = document.getElementById('create-room-pass').value;
    if (!name || !pass) return showPopup("All fields required");

    const passHash = await hashPassword(pass);
    socket.emit('createRoom', { username: myUsername, roomName: name, passwordHash: passHash });
    
    socket.once('roomCreated', async ({ roomId }) => {
        showPopup(`Room Created! ID: ${roomId}`);
        roomKey = await deriveKey(pass);
        socket.emit('joinRoom', { username: myUsername, roomId, passwordHash: passHash });
    });
}

async function joinRoom() {
    const id = document.getElementById('join-room-id').value;
    const pass = document.getElementById('join-room-pass').value;
    if (!id || !pass) return showPopup("Enter Room ID and Password");

    const passHash = await hashPassword(pass); 
    roomKey = await deriveKey(pass); 

    socket.emit('joinRoom', { username: myUsername, roomId: id, passwordHash: passHash });
}

// --- CHAT LOGIC ---
socket.on('joined', ({ roomId, roomName, adminName, isAdmin, expiryTime }) => {
    currentRoomId = roomId;
    showScreen('chat');
    document.getElementById('room-title').innerText = `Node: ${roomName}`;
    document.getElementById('host-display').innerText = `HOST: ${adminName}`;
    if (isAdmin) document.getElementById('host-display').innerText += " (YOU)";
    
    document.getElementById('chat-box').innerHTML = ''; 
    
    const delBtn = document.getElementById('btn-delete');
    const kickBtn = document.getElementById('btn-kick');

    if (isAdmin) {
        delBtn.classList.remove('hidden');
        kickBtn.classList.remove('hidden');
    } else {
        delBtn.classList.add('hidden');
        kickBtn.classList.add('hidden');
    }

    startTimer(expiryTime);
    sfx.join(); 
});

socket.on('error', (msg) => showPopup(msg));

socket.on('message', async ({ username, encryptedData, iv, isAdmin }) => {
    const text = await decryptMessage(encryptedData, iv);
    appendMessage(username, text, isAdmin);
    
    if (username !== myUsername) sfx.message();
});

socket.on('systemMessage', (msg) => {
    const div = document.createElement('div');
    div.classList.add('message', 'sys-msg');
    div.innerText = `> ${msg}`;
    const box = document.getElementById('chat-box');
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
    
    if (msg.includes('joined')) sfx.join();
    else if (msg.includes('left') || msg.includes('kicked')) sfx.leave();
});

// --- TYPING HANDLERS ---
socket.on('displayTyping', ({ username }) => {
    const indicator = document.getElementById('typing-indicator');
    indicator.innerText = `>_ [${username}] is keying data...`;
    indicator.classList.remove('hidden');
});

socket.on('hideTyping', () => {
    const indicator = document.getElementById('typing-indicator');
    indicator.classList.add('hidden');
});

async function sendMessage() {
    const input = document.getElementById('msg-input');
    const text = input.value;
    if (!text) return;

    socket.emit('stopTyping', { roomId: currentRoomId, username: myUsername });

    const { data, iv } = await encryptMessage(text);
    socket.emit('chatMessage', { 
        roomId: currentRoomId, 
        username: myUsername, 
        encryptedData: data, 
        iv: iv 
    });
    
    input.value = '';
}

function appendMessage(user, text, isAdmin) {
    const box = document.getElementById('chat-box');
    const div = document.createElement('div');
    div.classList.add('message');

    const adminTag = isAdmin ? `<span class="admin-tag">ADMIN</span>` : '';

    // 1. Create the User/Admin part as HTML (Safe, generated by us)
    const metaSpan = document.createElement('span');
    metaSpan.innerHTML = `${adminTag}<span class="user">[${user}]: </span>`;

    // 2. Create the Text part as Plain Text (SECURE against XSS)
    const textSpan = document.createElement('span');
    textSpan.classList.add('text');
    textSpan.textContent = text; // <--- This blocks HTML injection hacking

    // 3. Combine them
    div.appendChild(metaSpan);
    div.appendChild(textSpan);
    
    box.appendChild(div);
    
    setTimeout(() => {
        box.scrollTop = box.scrollHeight;
    }, 0);
}

function copyRoomId() {
    if (!currentRoomId) return;
    navigator.clipboard.writeText(currentRoomId).then(() => {
        const btn = document.getElementById('btn-copy-id');
        const originalText = btn.innerText;
        btn.innerText = "✅ COPIED";
        setTimeout(() => btn.innerText = originalText, 1500);
    }).catch(err => showPopup("Failed to copy ID"));
}

// --- ADMIN / CLEANUP ---
function adminDeleteRoom() {
    askConfirm("DESTROY this room immediately? This cannot be undone.", () => {
        socket.emit('deleteRoom', { roomId: currentRoomId, username: myUsername });
    });
}

function adminKickUser() {
    const target = prompt("Enter the exact username to BOOT (Case Sensitive):");
    if (target) {
        socket.emit('kickUser', { roomId: currentRoomId, targetUsername: target, adminUsername: myUsername });
    }
}

function leaveRoom() {
    location.reload(); 
}

socket.on('roomDestroyed', (reason) => {
    sfx.error();
    showPopup(`Connection Terminated: ${reason}`, () => {
        location.reload();
    });
});

socket.on('kicked', (reason) => {
    sfx.error();
    showPopup(`You were kicked: ${reason}`, () => {
        location.reload();
    });
});

// --- TIMER LOGIC ---
function startTimer(expiryTime) {
    if (timerInterval) clearInterval(timerInterval);
    
    const timerDisplay = document.getElementById('timer');
    const warning = document.getElementById('warning-msg');
    const input = document.getElementById('msg-input');

    timerInterval = setInterval(() => {
        const now = Date.now();
        const diff = expiryTime - now;

        if (diff <= 0) {
            clearInterval(timerInterval);
            timerDisplay.innerText = "00:00:00";
            input.disabled = true;
            input.placeholder = "CONNECTION LOST";
            return;
        }

        if (diff < 5 * 60 * 1000) warning.classList.remove('hidden');

        const h = Math.floor((diff / (1000 * 60 * 60)) % 24);
        const m = Math.floor((diff / (1000 * 60)) % 60);
        const s = Math.floor((diff / 1000) % 60);
        
        timerDisplay.innerText = `${pad(h)}:${pad(m)}:${pad(s)}`;
    }, 1000);
}

function pad(n) { return n < 10 ? '0' + n : n; }