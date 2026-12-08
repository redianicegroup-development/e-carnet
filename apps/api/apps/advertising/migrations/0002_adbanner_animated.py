from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("advertising", "0001_initial")]
    operations = [
        migrations.AddField(model_name="adbanner", name="animated", field=models.BooleanField(default=False)),
    ]
