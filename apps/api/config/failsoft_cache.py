"""Cache Redis qui ne fait pas échouer la requête quand Redis est indisponible (voir config/failsoft.py pour le principe et ses limites)."""
from django.core.cache.backends.redis import RedisCache

from .failsoft import soft


class FailSoftRedisCache(RedisCache):
    get = soft(lambda key, default=None, *a, **k: default)(RedisCache.get)
    set = soft(None)(RedisCache.set)
    add = soft(True)(RedisCache.add)  # « ajouté » : une limite qui ne se compte plus laisse passer
    delete = soft(False)(RedisCache.delete)
    touch = soft(False)(RedisCache.touch)
    has_key = soft(False)(RedisCache.has_key)
    get_many = soft(lambda keys, *a, **k: {})(RedisCache.get_many)
    set_many = soft(lambda data, *a, **k: list(data))(RedisCache.set_many)
    delete_many = soft(None)(RedisCache.delete_many)
    incr = soft(lambda key, delta=1, *a, **k: delta)(RedisCache.incr)
    clear = soft(None)(RedisCache.clear)
