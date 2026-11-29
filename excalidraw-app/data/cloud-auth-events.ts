type AuthRequiredListener = () => void;

const authRequiredListeners = new Set<AuthRequiredListener>();

export const notifyAuthRequired = () => {
  for (const listener of authRequiredListeners) {
    listener();
  }
};

export const onAuthRequired = (listener: AuthRequiredListener) => {
  authRequiredListeners.add(listener);
  return () => {
    authRequiredListeners.delete(listener);
  };
};
