export async function grow() {
  throw Error(
    'Native-only build needs public/tree-assets/trees.vtr. Generate it using ?bakeTrees=1 in the development build.'
  );
}
