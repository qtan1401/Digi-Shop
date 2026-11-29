/* ===== ADMIN LOGIN CONTROLLER (/admin) =====
 * Chỉ sử dụng POST /api/auth/admin/login.
 * Nếu tài khoản Admin có forcePasswordChange = true, mở ngay form đổi mật khẩu lần đầu
 * ngay trong cổng /admin (không phụ thuộc /profile.html của khách hàng).
 */
(() => {
    "use strict";

    const signinPanel = document.getElementById("admin-signin-panel");
    const forcePanel = document.getElementById("admin-force-password-panel");
    const loginForm = document.getElementById("admin-login-form");
    const forceForm = document.getElementById("admin-force-password-form");
    const loginAlert = document.getElementById("admin-login-alert");
    const forceAlert = document.getElementById("admin-force-alert");

    if (!loginForm || !window.DigiAuth) return;

    const showAlert = (node, message, state = "error") => {
        if (!node) return;
        node.textContent = message || "";
        node.dataset.state = message ? state : "";
        node.hidden = !message;
    };

    const clearErrors = (form, attr) => {
        form.querySelectorAll(`[${attr}]`).forEach((el) => { el.textContent = ""; });
        form.querySelectorAll("[aria-invalid]").forEach((el) => { el.setAttribute("aria-invalid", "false"); });
    };

    const setFieldError = (form, attr, field, message) => {
        const input = form.querySelector(`[name="${field}"]`);
        const error = form.querySelector(`[${attr}="${field}"]`);
        if (input) input.setAttribute("aria-invalid", message ? "true" : "false");
        if (error) error.textContent = message || "";
    };

    const setBusy = (button, busy, busyText) => {
        if (!button) return;
        const label = button.querySelector("span") || button;
        if (!button.dataset.idleLabel) button.dataset.idleLabel = label.textContent;
        button.disabled = busy;
        label.textContent = busy ? busyText : button.dataset.idleLabel;
    };

    // Toggle hiện/ẩn mật khẩu
    document.querySelectorAll("[data-toggle-password]").forEach((button) => {
        button.addEventListener("click", () => {
            const target = document.getElementById(button.dataset.togglePassword);
            if (!target) return;
            const reveal = target.type === "password";
            target.type = reveal ? "text" : "password";
            button.textContent = reveal ? "Ẩn" : "Hiện";
            button.setAttribute("aria-label", reveal ? "Ẩn mật khẩu" : "Hiện mật khẩu");
            button.setAttribute("aria-pressed", String(reveal));
        });
    });

    const openForcePasswordStep = (prefillCurrent = "") => {
        signinPanel.hidden = true;
        forcePanel.hidden = false;
        showAlert(forceAlert, "");
        if (prefillCurrent && forceForm.currentPassword) {
            forceForm.currentPassword.value = prefillCurrent;
            forceForm.newPassword.focus();
        } else {
            forceForm.currentPassword?.focus();
        }
    };

    // Kiểm tra phiên hiện tại (trường hợp Admin đã đăng nhập nhưng đang cần đổi mật khẩu lần đầu)
    window.DigiAuth.ready.then((state) => {
        if (state?.authenticated && state.user?.role === "admin") {
            if (state.user.forcePasswordChange) {
                openForcePasswordStep();
            } else {
                window.location.replace("/admin/app");
            }
        } else {
            loginForm.identifier?.focus();
        }
    });

    loginForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        clearErrors(loginForm, "data-error-for");
        showAlert(loginAlert, "");

        const identifier = loginForm.identifier.value.trim();
        const password = loginForm.password.value;
        const remember = Boolean(loginForm.remember?.checked);

        let invalid = false;
        if (!identifier) {
            setFieldError(loginForm, "data-error-for", "identifier", "Nhập tên đăng nhập hoặc email quản trị.");
            invalid = true;
        }
        if (password.length < 6) {
            setFieldError(loginForm, "data-error-for", "password", "Mật khẩu phải có ít nhất 6 ký tự.");
            invalid = true;
        }
        if (invalid) {
            loginForm.querySelector('[aria-invalid="true"]')?.focus();
            return;
        }

        const submitBtn = document.getElementById("admin-login-submit");
        setBusy(submitBtn, true, "Đang xác thực…");
        try {
            const payload = await window.DigiAuth.api("/api/auth/admin/login", {
                method: "POST",
                body: { identifier, password, remember }
            });
            const user = payload?.data?.user;
            if (user?.forcePasswordChange) {
                loginForm.reset();
                openForcePasswordStep(password);
                return;
            }
            window.location.replace("/admin/app");
        } catch (error) {
            showAlert(loginAlert, error.message || "Thông tin đăng nhập không đúng.");
            loginForm.password.value = "";
            loginForm.password.focus();
        } finally {
            setBusy(submitBtn, false);
        }
    });

    if (forceForm) {
        forceForm.addEventListener("submit", async (event) => {
            event.preventDefault();
            clearErrors(forceForm, "data-force-error");
            showAlert(forceAlert, "");

            const currentPassword = forceForm.currentPassword.value;
            const newPassword = forceForm.newPassword.value;
            const confirmPassword = forceForm.confirmPassword.value;

            let invalid = false;
            if (!currentPassword) {
                setFieldError(forceForm, "data-force-error", "currentPassword", "Nhập mật khẩu hiện tại.");
                invalid = true;
            }
            if (newPassword.length < 6) {
                setFieldError(forceForm, "data-force-error", "newPassword", "Mật khẩu mới phải có ít nhất 6 ký tự.");
                invalid = true;
            }
            if (newPassword !== confirmPassword) {
                setFieldError(forceForm, "data-force-error", "confirmPassword", "Mật khẩu nhập lại chưa khớp.");
                invalid = true;
            }
            if (invalid) {
                forceForm.querySelector('[aria-invalid="true"]')?.focus();
                return;
            }

            const submitBtn = document.getElementById("admin-force-submit");
            setBusy(submitBtn, true, "Đang cập nhật…");
            try {
                await window.DigiAuth.api("/api/auth/change-password", {
                    method: "POST",
                    body: { currentPassword, newPassword }
                });
                forceForm.reset();
                window.location.replace("/admin/app");
            } catch (error) {
                showAlert(forceAlert, error.message || "Không thể đổi mật khẩu. Vui lòng thử lại.");
            } finally {
                setBusy(submitBtn, false);
            }
        });
    }
})();
