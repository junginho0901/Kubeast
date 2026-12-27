"""k8s_get_resource_yaml with the type or the namespace left out reads the object of exactly that name, never one whose
name merely holds it."""
import pytest

from app.services.ai import resolvers


class _Cluster:
    def __init__(self, objects):
        self.objects = objects  # (type, namespace, name)

    async def get_resources(self, resource_type, namespace=None, all_namespaces=None, output=None):
        return {"data": {"items": [{"metadata": {"name": n, "namespace": ns}} for t, ns, n in self.objects
                                   if t == resource_type and namespace in (None, ns)]}}


class _Service:
    def __init__(self, *objects):
        self.k8s_service = _Cluster(objects)


async def _locate(service, name, namespace=None, kind=None):
    return await resolvers._locate_resource_for_yaml(service, name, namespace, kind)


@pytest.mark.asyncio
async def test_a_longer_name_is_not_read_for_the_one_asked():
    service = _Service(("deployments", "shop", "checkout-mock"))
    with pytest.raises(Exception, match="No resource is named 'checkout'.*checkout-mock"):
        await _locate(service, "checkout")
    # with a type, tool-server is asked for the name itself and answers that there is none
    assert await _locate(service, "checkout", kind="deployments") == {
        "resource_type": "deployments", "resource_name": "checkout", "namespace": None}


@pytest.mark.asyncio
async def test_the_exact_name_wins_over_longer_ones_of_an_earlier_type():
    many = [("deployments", "shop", f"checkout-{i}") for i in range(30)]
    service = _Service(*many, ("services", "shop", "checkout"))
    assert await _locate(service, "checkout") == {"resource_type": "services", "resource_name": "checkout", "namespace": "shop"}


@pytest.mark.asyncio
async def test_a_said_namespace_is_kept():
    service = _Service(("deployments", "pay", "checkout"))
    with pytest.raises(Exception, match="No resource is named"):
        await _locate(service, "checkout", namespace="shop")


@pytest.mark.asyncio
async def test_two_namespaces_of_one_name_are_asked_about():
    service = _Service(("deployments", "pay", "checkout"), ("deployments", "shop", "checkout"))
    with pytest.raises(Exception, match="Multiple"):
        await _locate(service, "checkout")


class _Unlisted(_Cluster):
    """Lists of the types named fail; the others answer."""

    def __init__(self, objects, failing):
        super().__init__(objects)
        self.failing = failing

    async def get_resources(self, resource_type, **kwargs):
        if resource_type in self.failing:
            raise Exception("forbidden")
        return await super().get_resources(resource_type, **kwargs)


@pytest.mark.asyncio
@pytest.mark.parametrize("failing", [
    ("pods",),
    ("deployments", "statefulsets", "daemonsets", "pods", "services", "ingresses", "jobs", "cronjobs"),
])
async def test_a_list_that_failed_is_not_said_to_hold_no_such_object(failing):
    service = _Service()
    service.k8s_service = _Unlisted((), failing)
    with pytest.raises(Exception) as raised:
        await _locate(service, "checkout")
    said = str(raised.value)
    assert "No resource is named" not in said and "forbidden" in said and "pods" in said
