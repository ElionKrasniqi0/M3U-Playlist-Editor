(function (root) {
  'use strict';

  const stackId = 'toast-stack';

  function ensureStack() {
    let stack = document.getElementById(stackId);
    if (!stack) {
      stack = document.createElement('div');
      stack.id = stackId;
      stack.className = 'toast-stack';
      stack.setAttribute('aria-live', 'polite');
      document.body.appendChild(stack);
    }
    return stack;
  }

  function show(message, type) {
    const stack = ensureStack();
    const toast = document.createElement('div');
    toast.className = 'toast toast-' + (type || 'info');
    toast.textContent = message;
    stack.appendChild(toast);
    window.setTimeout(() => {
      toast.classList.add('toast-out');
      window.setTimeout(() => toast.remove(), 220);
    }, 3200);
  }

  root.M3UStudio = root.M3UStudio || {};
  root.M3UStudio.notifications = {
    show,
    info(message) { show(message, 'info'); },
    success(message) { show(message, 'success'); },
    warning(message) { show(message, 'warning'); },
    error(message) { show(message, 'error'); },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
