"""The rollout card's ValidatingAdmissionPolicy and the node card's ResourceClaim (K8s object names a refusal or an
allocation failure writes), and the sentences that hold neither."""

import pytest

from app.services import rule_cards

CARDS = rule_cards.cards_of("", "")


def picked(text):
    return [card.kind for card in rule_cards.pick(CARDS, texts=[text])]


@pytest.mark.parametrize("text,kind", [
    ('deployments.apps "web" is forbidden: ValidatingAdmissionPolicy \'no-latest\' with binding \'no-latest-b\' denied request', "rollout"),
    ("create Pod failed: ValidatingAdmissionPolicy require-limits denied the pod", "rollout"),
    ("0/5 nodes are available: waiting for ResourceClaim gpu-claim to be allocated", "node"),
    ("pod has unallocated ResourceClaim shared-gpu", "node"),
])
def test_the_object_names_pick_their_card(text, kind):
    assert kind in picked(text)


@pytest.mark.parametrize("text,kind", [
    ("fork: Cannot allocate memory", "node"),
    ("nginx proxy denied request from 10.0.0.4", "rollout"),
])
def test_a_sentence_with_only_the_general_words_picks_neither_card(text, kind):
    assert kind not in picked(text)
