from django.urls import path

from .views import AdminBannerImageView, AdminBannerListCreateView, AdminBannerWithdrawView, BannerClickView, BannerImageView, BannerImpressionView, SpaceBannerView

urlpatterns = [
    path("admin/banners/", AdminBannerListCreateView.as_view()),
    path("admin/banners/<uuid:banner_id>/withdraw/", AdminBannerWithdrawView.as_view()),
    path("admin/banners/<uuid:banner_id>/image/<str:variant>/", AdminBannerImageView.as_view()),
    path("banner/", SpaceBannerView.as_view()),
    path("banners/<uuid:banner_id>/image/<str:variant>/", BannerImageView.as_view()),
    path("banners/<uuid:banner_id>/click/", BannerClickView.as_view()),
    path("banners/<uuid:banner_id>/impression/", BannerImpressionView.as_view()),
]
