from functools import lru_cache
import threading

_MODEL_LOCK = threading.Lock()


@lru_cache(maxsize=1)
def _get_model(model_name: str):
    with _MODEL_LOCK:
        from sentence_transformers import SentenceTransformer

        try:
            return SentenceTransformer(model_name, local_files_only=True)
        except Exception:
            return SentenceTransformer(model_name)
