from django.urls import path
from .auth_views import AccountAvatarView, ContextSelectView, CurrentAccountView, IdentityProfileView, LoginView, LogoutAllView, LogoutView, OAuthIdentityListView, OAuthIdentityUnlinkView, PasswordChangeView, PatientOnboardingView, RecoveryAnswerView, RecoveryQuestionView, RecoveryResetView, RecoverySetupView, RegisterView
from .oauth_views import OAuthCallbackView, OAuthProviderAvailabilityView, OAuthStartView
from .contact_views import PublicContactView
from .views import CurrentAccountThemeView
from .visitor_views import AnonymousClickView, AnonymousVisitView, ProductActionSurveyTriggerView, ProductExperienceSurveySubmitView, ProductSurveySubmitView, ProductSurveySummaryView, PublicFeedbackView
from .admin_views import AdminContactMessageStatusView, AdminDashboardView, AdminFeedbackStatusView
from .admin_pilot import AdminPilotView
from .admin_platform import AdminPlatformOverviewView
from .admin_users import AdminLoginEventsView, AdminUserSessionsView, AdminUserStatusView, AdminUsersView
from .ops_portal import OpsLoginView, OpsLogoutView, OpsSessionView
from .admin_operations import AdminOperationsIncidentView, AdminOperationsSummaryView
from .admin_audit import AdminAuditExportView, AdminAuditJournalView
from .monitoring_webhook import MonitoringWebhookView
from .account_action_views import AdminAccountActionRequestsView, CurrentAccountActionRequestsView
urlpatterns = [
    path("register/", RegisterView.as_view()), path("login/", LoginView.as_view()), path("logout/", LogoutView.as_view()), path("logout-all/", LogoutAllView.as_view()),
    path("analytics/visits/", AnonymousVisitView.as_view(), name="anonymous-visitor-visit"),
    path("analytics/clicks/", AnonymousClickView.as_view(), name="anonymous-visitor-click"),
    path("feedback/", PublicFeedbackView.as_view(), name="public-feedback"),
    path("contact/", PublicContactView.as_view(), name="public-contact"),
    path("feedback2/summary/", ProductSurveySummaryView.as_view(), name="product-survey-summary"),
    path("feedback2/", ProductSurveySubmitView.as_view(), name="product-survey-submit"),
    path("analytics/product-action/", ProductActionSurveyTriggerView.as_view(), name="product-action-survey-trigger"),
    path("feedback2/product/", ProductExperienceSurveySubmitView.as_view(), name="product-experience-survey-submit"),
    path("admin/dashboard/", AdminDashboardView.as_view(), name="admin-dashboard"),
    path("admin/pilot/", AdminPilotView.as_view(), name="admin-pilot"),
    path("admin/feedback/<uuid:feedback_id>/", AdminFeedbackStatusView.as_view(), name="admin-feedback-status"),
    path("ops/login/", OpsLoginView.as_view(), name="ops-login"),
    path("ops/logout/", OpsLogoutView.as_view(), name="ops-logout"),
    path("ops/session/", OpsSessionView.as_view(), name="ops-session"),
    path("ops/summary/", AdminOperationsSummaryView.as_view(), name="ops-summary"),
    path("admin/overview/", AdminPlatformOverviewView.as_view(), name="admin-overview"),
    path("admin/users/", AdminUsersView.as_view(), name="admin-users"),
    path("admin/users/<int:user_id>/status/", AdminUserStatusView.as_view(), name="admin-user-status"),
    path("admin/users/<int:user_id>/sessions/revoke/", AdminUserSessionsView.as_view(), name="admin-user-sessions-revoke"),
    path("admin/login-events/", AdminLoginEventsView.as_view(), name="admin-login-events"),
    path("admin/audit/", AdminAuditJournalView.as_view(), name="admin-audit-journal"),
    path("admin/audit/export/", AdminAuditExportView.as_view(), name="admin-audit-export"),
    path("ops/incidents/<uuid:incident_id>/", AdminOperationsIncidentView.as_view(), name="ops-incident"),
    path("monitoring/webhook/", MonitoringWebhookView.as_view(), name="monitoring-webhook"),
    path("admin/contact-messages/<uuid:message_id>/", AdminContactMessageStatusView.as_view(), name="admin-contact-message-status"),
    path("admin/account-requests/", AdminAccountActionRequestsView.as_view(), name="admin-account-action-requests"),
    path("me/", CurrentAccountView.as_view()), path("me/profile/", IdentityProfileView.as_view()), path("me/password/", PasswordChangeView.as_view()), path("me/avatar/", AccountAvatarView.as_view()), path("me/theme/", CurrentAccountThemeView.as_view(), name="current-account-theme"),
    path("me/account-requests/", CurrentAccountActionRequestsView.as_view(), name="current-account-action-requests"),
    path("oauth/providers/", OAuthProviderAvailabilityView.as_view()), path("oauth/identities/", OAuthIdentityListView.as_view()), path("oauth/identities/<str:provider>/", OAuthIdentityUnlinkView.as_view()),
    path("contexts/select/", ContextSelectView.as_view()), path("onboarding/patient/", PatientOnboardingView.as_view()), path("me/recovery/", RecoverySetupView.as_view()),
    path("recovery/question/", RecoveryQuestionView.as_view(), name="recovery-question"), path("recovery/answer/", RecoveryAnswerView.as_view(), name="recovery-answer"), path("recovery/reset/", RecoveryResetView.as_view(), name="recovery-reset"),
    path("oauth/<str:provider>/start/", OAuthStartView.as_view()), path("oauth/<str:provider>/callback/", OAuthCallbackView.as_view()),
]
