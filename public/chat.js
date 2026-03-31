(function initRealtimeChat() {
  const bootstrap = document.getElementById('chat-bootstrap');
  if (!bootstrap) {
    return;
  }

  const socket = io();
  const state = {
    userId: Number(bootstrap.dataset.userId),
    activeChatUserId: bootstrap.dataset.activeChatUserId
      ? Number(bootstrap.dataset.activeChatUserId)
      : null,
    onlineUserIds: new Set(
      (bootstrap.dataset.onlineUserIds || '')
        .split(',')
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value) && value > 0)
    )
  };

  const privateForm = document.getElementById('private-form');
  const privateInput = document.getElementById('private-message-input');
  const privateList = document.getElementById('private-message-list');
  const privateEmpty = document.getElementById('private-empty');
  const privateSeenIndicator = document.getElementById('private-seen-indicator');

  const groupForm = document.getElementById('group-form');
  const groupInput = document.getElementById('group-message-input');
  const groupList = document.getElementById('group-message-list');
  const groupEmpty = document.getElementById('group-empty');

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function appendMessage(list, message, mine) {
    const article = document.createElement('article');
    article.className = `message-item ${mine ? 'mine' : ''}`;
    article.dataset.senderId = String(message.sender_id || '');
    article.dataset.seenAt = message.seen_at || '';
    article.innerHTML = `
      <header>
        <strong>${escapeHtml(message.sender_name || 'Unknown')}</strong>
        <time>${escapeHtml(message.created_at || '')}</time>
      </header>
      <p>${escapeHtml(message.content || '')}</p>
    `;
    list.appendChild(article);
    list.scrollTop = list.scrollHeight;
  }

  function renderOnlineState() {
    document.querySelectorAll('.session-pill[data-user-id]').forEach((sessionPill) => {
      const userId = Number(sessionPill.dataset.userId);
      const dot = sessionPill.querySelector('.online-dot');
      if (!dot) {
        return;
      }

      if (state.onlineUserIds.has(userId)) {
        dot.classList.add('online');
      } else {
        dot.classList.remove('online');
      }
    });
  }

  function markCurrentConversationAsSeen() {
    if (!state.activeChatUserId) {
      return;
    }

    socket.emit('mark_private_seen', {
      withUserId: state.activeChatUserId
    });
  }

  if (privateForm && privateInput) {
    privateForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const content = privateInput.value.trim();
      if (!content || !state.activeChatUserId) {
        return;
      }
      socket.emit('private_message', {
        receiverId: state.activeChatUserId,
        content
      });
      if (privateSeenIndicator) {
        privateSeenIndicator.textContent = '';
      }
      privateInput.value = '';
    });
  }

  if (groupForm && groupInput) {
    groupForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const content = groupInput.value.trim();
      if (!content) {
        return;
      }
      socket.emit('group_message', { content });
      groupInput.value = '';
    });
  }

  socket.on('private_message', (message) => {
    if (!privateList || !state.activeChatUserId) {
      return;
    }

    const isCurrentChat =
      (message.sender_id === state.userId && message.receiver_id === state.activeChatUserId) ||
      (message.sender_id === state.activeChatUserId && message.receiver_id === state.userId);

    if (!isCurrentChat) {
      return;
    }

    if (privateEmpty) {
      privateEmpty.remove();
    }

    appendMessage(privateList, message, message.sender_id === state.userId);

    if (message.sender_id !== state.userId) {
      markCurrentConversationAsSeen();
      return;
    }

    if (privateSeenIndicator) {
      privateSeenIndicator.textContent = '';
    }
  });

  socket.on('private_seen', (payload) => {
    if (!state.activeChatUserId) {
      return;
    }

    if (Number(payload?.seenByUserId) !== state.activeChatUserId) {
      return;
    }

    if (privateSeenIndicator) {
      privateSeenIndicator.textContent = 'Seen';
    }

    if (!privateList) {
      return;
    }

    privateList.querySelectorAll('.message-item.mine').forEach((messageItem) => {
      messageItem.dataset.seenAt = payload?.seenAt || '';
    });
  });

  socket.on('group_message', (message) => {
    if (!groupList) {
      return;
    }

    if (groupEmpty) {
      groupEmpty.remove();
    }

    appendMessage(groupList, message, message.sender_id === state.userId);
  });

  socket.on('online_snapshot', (payload) => {
    state.onlineUserIds = new Set((payload?.onlineUserIds || []).map((id) => Number(id)));
    renderOnlineState();
  });

  socket.on('user_status', (payload) => {
    const userId = Number(payload?.userId);
    if (!userId) {
      return;
    }

    if (payload?.isOnline) {
      state.onlineUserIds.add(userId);
    } else {
      state.onlineUserIds.delete(userId);
    }
    renderOnlineState();
  });

  renderOnlineState();
  markCurrentConversationAsSeen();
})();
