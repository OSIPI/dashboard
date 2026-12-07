<script lang="ts">
	import { page } from '$app/state';
	import { DCE_REFERENCE_ID } from '$lib/imports/dce-catalog';
	import DceWorkspace from './DceWorkspace.svelte';
	import IvimWorkspace from './IvimWorkspace.svelte';
</script>

{#if page.url.searchParams.get('reference') === DCE_REFERENCE_ID}
	<DceWorkspace />
{:else}
	<IvimWorkspace />
{/if}
