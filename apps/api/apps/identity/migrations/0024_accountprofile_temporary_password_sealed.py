from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("identity", "0023_platformpilot")]

    operations = [
        migrations.AddField(
            model_name="accountprofile",
            name="temporary_password_sealed",
            field=models.TextField(blank=True, default=""),
        ),
    ]
