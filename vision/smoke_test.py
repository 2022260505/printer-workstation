"""Run with a single-person test image and a portrait of a different person."""
import argparse
from pathlib import Path
import tempfile

import numpy as np

from identity_worker import IdentityPipeline, Templates, read_image


def smoke(models, person_path, other_path):
    person = read_image(person_path)
    other = read_image(other_path)
    pipeline = IdentityPipeline(models, {})
    enrolled = pipeline.matcher.embedding(person)
    unknown = pipeline.matcher.embedding(other)
    assert enrolled is not None and unknown is not None
    with tempfile.TemporaryDirectory(prefix="lab-manager-vision-test-") as folder:
        store = Templates(Path(folder))
        store.write({"test-account": [enrolled.tolist()]})
        assert b"test-account" not in store.path.read_bytes()
        pipeline.templates = store.read()
        assert pipeline.inspect(person) == ("test-account", 1)
        assert pipeline.matcher.identify(unknown, pipeline.templates) is None
        assert pipeline.inspect(np.zeros_like(person)) == (None, 0)
        assert pipeline.inspect(np.concatenate([person, person], axis=1)) == (None, 2)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("models", type=Path)
    parser.add_argument("person", type=Path)
    parser.add_argument("other", type=Path)
    args = parser.parse_args()
    smoke(args.models, args.person, args.other)
    print("PASS: real YOLOX, YuNet/SFace, unknown rejection, groups, and Windows DPAPI")
