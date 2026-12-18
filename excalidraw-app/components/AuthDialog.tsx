import React, { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import {
  LockedIconFilled,
  eyeIcon,
  eyeClosedIcon,
} from "@excalidraw/excalidraw/components/icons";

import { verifyAuthPassword } from "../data/cloudStorage";

import "./AuthDialog.scss";
import { WorkspaceDialog } from "./WorkspaceDialog";

interface AuthDialogProps {
  isOpen: boolean;
  onSuccess: () => void;
  onClose?: () => void;
  closable?: boolean;
}

export const AuthDialog: React.FC<AuthDialogProps> = ({
  isOpen,
  onSuccess,
  onClose,
  closable = false,
}) => {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isShaking, setIsShaking] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (isOpen) {
      setPassword("");
      setError("");
      setIsShaking(false);
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 50);
      return () => {
        clearTimeout(timer);
        if (shakeTimerRef.current) {
          clearTimeout(shakeTimerRef.current);
          shakeTimerRef.current = null;
        }
      };
    }
    if (shakeTimerRef.current) {
      clearTimeout(shakeTimerRef.current);
      shakeTimerRef.current = null;
    }
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  const triggerError = (msg: string) => {
    setError(msg);
    setIsShaking(true);
    if (shakeTimerRef.current) {
      clearTimeout(shakeTimerRef.current);
    }
    shakeTimerRef.current = setTimeout(() => {
      shakeTimerRef.current = null;
      setIsShaking(false);
    }, 500);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) {
      e.preventDefault();
    }
    if (isLoading) {
      return;
    }
    if (!password.trim()) {
      triggerError("请输入访问密码");
      inputRef.current?.focus();
      return;
    }
    setIsLoading(true);
    setError("");

    try {
      // Only trim for the empty-value check; configured passwords may
      // intentionally contain leading or trailing whitespace.
      const ok = await verifyAuthPassword(password);
      if (ok) {
        setPassword("");
        onSuccess();
      } else {
        triggerError("访问密码错误，请重新输入");
        inputRef.current?.select();
      }
    } catch {
      triggerError("连接认证服务失败，请稍后重试");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <WorkspaceDialog
      onClose={() => {
        setPassword("");
        onClose?.();
      }}
      className="auth-dialog"
      ariaLabel="访问授权验证"
      closable={Boolean(closable && onClose)}
    >
      <div className="auth-dialog-card">
        <div className="auth-dialog-header">
          <div className="auth-dialog-badge" aria-hidden="true">
            {LockedIconFilled}
          </div>
          <h2 className="auth-dialog-title">访问授权验证</h2>
          <p className="auth-dialog-desc">
            请输入访问密码以解锁云端画板与同步功能
          </p>
        </div>

        <form onSubmit={handleSubmit} className="auth-dialog-form">
          <label className="auth-dialog-label" htmlFor="auth-password-input">
            访问密码
          </label>
          <div
            className={clsx("auth-dialog-input-group", {
              "is-shaking": isShaking,
            })}
          >
            <input
              ref={inputRef}
              id="auth-password-input"
              type={showPassword ? "text" : "password"}
              name="password"
              aria-invalid={!!error}
              aria-describedby={error ? "auth-password-error" : undefined}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) {
                  setError("");
                }
              }}
              className={clsx("auth-dialog-input", { "has-error": !!error })}
              autoComplete="current-password"
              disabled={isLoading}
              autoFocus
            />
            <button
              type="button"
              className="auth-dialog-toggle-visibility"
              aria-label={showPassword ? "隐藏密码" : "显示密码"}
              title={showPassword ? "隐藏密码" : "显示密码"}
              onClick={() => setShowPassword(!showPassword)}
            >
              {showPassword ? eyeClosedIcon : eyeIcon}
            </button>
          </div>

          {error && (
            <div
              id="auth-password-error"
              className={clsx("auth-dialog-error", { "is-shaking": isShaking })}
              role="alert"
            >
              <span className="auth-dialog-error-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="15" height="15">
                  <path d="M12 3.5 21 20H3L12 3.5Z" />
                  <path d="M12 10v4.5" />
                  <circle cx="12" cy="17.2" r="0.6" fill="currentColor" />
                </svg>
              </span>
              <span>{error}</span>
            </div>
          )}

          <div className="auth-dialog-actions">
            <button
              type="submit"
              className="auth-submit-btn"
              disabled={isLoading}
            >
              {isLoading ? (
                <>
                  <span className="auth-btn-spinner" aria-hidden="true" />
                  <span>验证中...</span>
                </>
              ) : (
                <span>确认进入</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </WorkspaceDialog>
  );
};
