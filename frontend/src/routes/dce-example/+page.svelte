<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { DCE_REFERENCE_QUERY } from '$lib/imports/dce-catalog';

	const destination = $derived(resolve('/viewer') + DCE_REFERENCE_QUERY);
	onMount(() => {
		void goto(destination, { replaceState: true }).catch(() => {
			// Leave the normal link available if client navigation fails.
		});
	});
</script>

<a class="button m-auto" href={destination}>Open DCE dataset in the viewer</a>
