const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// In-memory storage
// Room Structure: { roomId: { name, passwordHash, admin, expiryTime, users: [], blacklist: [] } }
const rooms = {};

io.on('connection', (socket) => {
    console.log('User connected:', socket.id);

    // 1. Create Room
    socket.on('createRoom', ({ username, roomName, passwordHash }) => {
        const roomId = Math.random().toString(36).substring(2, 9);
        const expiryTime = Date.now() + (120 * 60 * 1000); // 2 hours

        rooms[roomId] = {
            name: roomName,
            passwordHash,
            admin: username,
            expiryTime,
            users: [],
            blacklist: [] // Store banned usernames here
        };

        // Auto-delete timer
        setTimeout(() => {
            if (rooms[roomId]) {
                deleteRoom(roomId, 'Chatroom expired');
            }
        }, 120 * 60 * 1000);

        socket.emit('roomCreated', { roomId });
    });

    // 2. Join Room
    socket.on('joinRoom', ({ username, roomId, passwordHash }) => {
        const room = rooms[roomId];

        if (!room) {
            socket.emit('error', 'Room not found.');
            return;
        }

        if (room.passwordHash !== passwordHash) {
            socket.emit('error', 'Incorrect password.');
            return;
        }

        // A. Check if user is Banned (Kicked)
        if (room.blacklist.includes(username)) {
            socket.emit('error', 'ACCESS DENIED: You have been kicked from this node.');
            return;
        }

        // B. Check if Username is already taken IN THIS ROOM
        const isTaken = room.users.find(u => u.username === username);
        if (isTaken) {
            socket.emit('error', `Username '${username}' is already active in this room. Choose another.`);
            return;
        }

        socket.join(roomId);
        socket.activeRoomId = roomId;
        socket.activeUsername = username;

        room.users.push({ id: socket.id, username });
        
        socket.emit('joined', {
            roomId,
            roomName: room.name,
            adminName: room.admin,
            isAdmin: room.admin === username,
            expiryTime: room.expiryTime
        });

        socket.to(roomId).emit('systemMessage', `${username} has joined the encrypted channel.`);
    });

    // 3. Relay Chat Message
    socket.on('chatMessage', ({ roomId, username, encryptedData, iv }) => {
        const room = rooms[roomId];
        if (room) {
            const isSenderAdmin = (room.admin === username);
            io.to(roomId).emit('message', { 
                username, 
                encryptedData, 
                iv, 
                isAdmin: isSenderAdmin
            });
        }
    });

    // 4. Admin Kick User (NEW)
    socket.on('kickUser', ({ roomId, targetUsername, adminUsername }) => {
        const room = rooms[roomId];
        
        // Validation: Room exists, requester is Admin, target isn't Admin
        if (room && room.admin === adminUsername && targetUsername !== adminUsername) {
            
            // Find target socket
            const targetUser = room.users.find(u => u.username === targetUsername);
            
            if (targetUser) {
                // Add to blacklist
                room.blacklist.push(targetUsername);

                // Notify Room
                io.to(roomId).emit('systemMessage', `"${targetUsername}" is kicked by admin "${adminUsername}"`);

                // Force Disconnect Target
                const targetSocket = io.sockets.sockets.get(targetUser.id);
                if (targetSocket) {
                    targetSocket.emit('kicked', 'You have been removed by the administrator.');
                    targetSocket.leave(roomId);
                    targetSocket.activeRoomId = null;
                }

                // Update user list
                room.users = room.users.filter(u => u.username !== targetUsername);
            }
        }
    });

    // 5. Admin Delete Room
    socket.on('deleteRoom', ({ roomId, username }) => {
        const room = rooms[roomId];
        if (room && room.admin === username) {
            const reason = `'${room.name}' destroyed by the admin '${username}'`;
            deleteRoom(roomId, reason);
        }
    });

    // 6. Handle Disconnect
    socket.on('disconnect', () => {
        const roomId = socket.activeRoomId;
        const username = socket.activeUsername;

        if (roomId && rooms[roomId]) {
            rooms[roomId].users = rooms[roomId].users.filter(u => u.id !== socket.id);
            io.to(roomId).emit('systemMessage', `${username} has left the encrypted channel.`);
        }
    });

    function deleteRoom(roomId, reason) {
        if (!rooms[roomId]) return;
        io.to(roomId).emit('roomDestroyed', reason);
        io.socketsLeave(roomId);
        delete rooms[roomId];
        console.log(`Room ${roomId} deleted. Reason: ${reason}`);
    }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));